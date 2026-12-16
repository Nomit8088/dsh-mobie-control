import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TaskJournal } from '@dsh-mobile/protocol/task-journal';
import { openQueue, scope } from './p5-queue-fixture.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'p5-queue-'));
  const path = join(dir, 'ledger.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { path, open() { const f = openQueue(path); t.after(() => { if (f.db.isOpen) f.db.close(); }); return f; } };
}
const ref = ({ taskId, itemId }) => ({ taskId, itemId });
const count = (db, table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;

test('P5-A offline → committed → new process → notify only', async t => {
  const { path, open } = fixture(t);
  const staged = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./p5-queue-fixture.mjs', import.meta.url)), 'offline-demo', path]));
  const f = open();
  f.clock.online = false;
  assert.deepEqual(await f.run({ ...ref(staged), action: 'get' }), staged);
  await assert.rejects(f.run({ ...ref(staged), action: 'review' }));
  f.clock.online = true;
  const review = await f.run({ ...ref(staged), action: 'review' });
  assert.deepEqual(review, { ...staged, reason: 'confirm' });
  assert.equal(count(f.db, 'task_commands'), 0);
  assert.equal(count(f.db, 'task_queue_items'), 1);
  assert.doesNotMatch(f.db.prepare('SELECT data FROM task_queue_facts').get().data, /测试原文|grantId|leaseId/);
  console.log({ staged, review, externalIntents: 0 });
});

test('concurrent staging, immutable revisions, edit vs withdraw vs claim, freeze across restart', async t => {
  const { open } = fixture(t), a = open(), stage = await a.prepare(), b = open();
  const [item, same] = await Promise.all([a.run(stage), b.run(stage)]);
  assert.deepEqual(item, same);
  assert.equal(item.ordinal, 1);
  await assert.rejects(a.run({ ...stage, messageId: 'edit' }), { code: 'turn/request-id-conflict' });
  const next = await b.run({ ...stage, operationId: 'next', messageId: 'next' });
  assert.equal(next.ordinal, 2);
  assert.equal(next.reason, 'earlier-item');
  await assert.rejects(b.run({ ...ref(next), action: 'claim', expectedRevision: 1 }));
  a.clock.online = true;
  const key = { ...ref(item), expectedRevision: 1 };
  const edit = { ...key, action: 'edit', operationId: 'edit', messageId: 'edit' };
  const edited = await a.run(edit);
  assert.deepEqual(await b.run(edit), edited);
  assert.equal(edited.queueRevision, 2);
  assert.notEqual(edited.sourceKey, item.sourceKey);
  assert.equal(a.db.prepare("SELECT COUNT(DISTINCT json_extract(data,'$.contentDigest')) AS n FROM task_queue_facts WHERE item_id=?").get(item.itemId).n, 2);
  const race = await Promise.allSettled([b.run({ ...key, expectedRevision: 2, action: 'claim' }),
  a.run({ ...key, expectedRevision: 2, action: 'withdraw', operationId: 'withdraw' }),
  b.run({ ...edit, expectedRevision: 2, messageId: 'note', operationId: 'change' })]);
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
  const facts = await a.service.queue.facts(scope, item.taskId, a.sources);
  assert.equal(new Set(facts.map(x => x.sourceKey)).size, 4);
  a.service.queue.freeze();
  const c = open();
  assert.deepEqual(await c.service.queue.facts(scope, item.taskId, c.sources), facts);
  await assert.rejects(c.run({ ...ref(next), action: 'claim', expectedRevision: 1 }));
});

test('rollback leaves no credential, no ordinal gap, no journal intent', async t => {
  const { open } = fixture(t), a = open(), stage = await a.prepare(), b = open();
  a.db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON task_queue_facts BEGIN SELECT RAISE(ABORT,'disk fault'); END`);
  await assert.rejects(a.run(stage), /disk fault/);
  assert.equal(count(b.db, 'task_queue_items'), 0);
  a.db.exec('BEGIN IMMEDIATE');
  await assert.rejects(b.run(stage), /locked/);
  a.db.exec('ROLLBACK');
  const item = await b.run(stage);
  assert.equal(item.ordinal, 1);
  b.service.queue.freeze();
  await assert.rejects(open().run({ ...ref(item), action: 'claim', expectedRevision: 1 }));
  assert.equal(count(b.db, 'task_commands'), 0);
});

test('expiry, withdrawal, stale content, capability, access and identity fences', async t => {
  const f = fixture(t).open(), stage = await f.prepare(), item = await f.run(stage);
  const review = { ...ref(item), action: 'review' };
  for (const key of ['spaceId', 'accountId', 'deviceId', 'threadId']) await assert.rejects(f.run(stage, { ...scope, [key]: 'other' }));
  await assert.rejects(f.run({ ...stage, action: 'approve' }));
  f.clock.online = true;
  f.clock.allowed = false;
  await assert.rejects(f.run(review), /revoked/);
  f.clock.allowed = true;
  f.target.environmentRevision++;
  await assert.rejects(f.run(review));
  f.target.environmentRevision--;
  f.target.enforceableActions = [];
  await assert.rejects(f.run(review));
  f.target.enforceableActions = ['inspect'];
  f.messages.get('note').text = 'different';
  await assert.rejects(f.run(review));
  const withdrawal = { ...ref(item), action: 'withdraw', operationId: 'withdraw', expectedRevision: 1 };
  assert.equal((await f.run(withdrawal)).state, 'withdrawn');
  assert.equal((await f.run(withdrawal)).queueRevision, 2);
  const next = await f.run({ ...stage, operationId: 'next', messageId: 'next' });
  f.clock.now = 2000;
  assert.equal((await f.run({ ...ref(next), action: 'get' })).state, 'expired');
  await assert.rejects(f.run({ ...ref(next), action: 'claim', expectedRevision: 2 }));
});

for (const phase of ['unknown', 'running', 'completed']) test(`P3 ${phase} survives queue reopen and gates claim`, async t => {
  const { open } = fixture(t), a = open(), stage = await a.prepare();
  a.clock.online = true;
  let calls = 0;
  const send = () => a.commands.send(scope, stage.taskId, a.sources, async command => {
    calls++;
    const { requestId } = new TaskJournal(a.db).status(command);
    return phase === 'unknown' ? null : { phase, requestId, turnId: 'original', sessionId: 'session', sourceSeq: 8 };
  });
  await send();
  const b = open(), item = await b.run(stage), claim = { ...ref(item), action: 'claim', expectedRevision: 1 };
  assert.equal(item.original.phase, phase);
  assert.equal(calls, 1);
  if (phase === 'completed') {
    assert.equal((await b.run(claim)).state, 'claimed');
    b.clock.now = 2500;
    assert.equal((await b.run({ ...ref(item), action: 'get' })).state, 'claimed');
  } else {
    assert.equal(item.reason, 'verify-original');
    await assert.rejects(b.run(claim));
    if (phase === 'running') {
      b.clock.online = false;
      await assert.rejects(b.service.queue.pause(scope, item.taskId, 'other', b.sources));
      assert.equal((await b.service.queue.pause(scope, item.taskId, 'original', b.sources)).state, 'stop-undelivered');
      assert.equal((await a.run({ ...ref(item), action: 'review' })).reason, 'stop-undelivered');
    }
  }
  b.db.exec("DELETE FROM task_records WHERE kind='command'");
  await assert.rejects(b.run({ ...ref(item), action: 'get' }));
  assert.equal(count(b.db, 'task_commands'), 1);
});

test('P3 ledger upgrade: reconcile lost original before notification, never submit the queued note', async t => {
  const { open } = fixture(t), a = open(), stage = await a.prepare();
  a.clock.online = true;
  let submissions = 0, lookups = 0;
  const host = fixture(t).open(), journal = new TaskJournal(host.db);
  const original = await a.commands.send(scope, stage.taskId, a.sources, async command => {
    submissions++;
    const { receipt } = journal.begin(command);
    journal.record(command, { ...receipt, phase: 'completed', sessionId: 'session', turnId: 't', sourceSeq: 7 });
    return null;
  });
  assert.equal(original.phase, 'unknown');
  // Leave only the pre-queue schema in this temporary node database.
  a.db.exec('DROP TABLE task_queue_items; DROP TABLE task_queue_facts; DROP TABLE task_queue_freeze; DROP TABLE task_queue_stops');
  a.db.close();
  const b = open();
  b.clock.online = false;
  const item = await b.run(stage);
  assert.equal(item.reason, 'verify-original');
  b.db.close();
  const c = open();
  const lookup = async (command, requestId) => {
    lookups++;
    assert.equal(command.commandId, item.originalCommandId);
    assert.equal(requestId, original.requestId);
    return journal.status(command);
  };
  for (let i = 0; i < 2; i++) {
    const review = await c.commands.reviewQueued(scope, ref(item), c.sources, lookup);
    assert.equal(review.original.phase, 'completed');
    assert.equal(review.original.sourceSeq, 7);
    assert.equal(review.sourceKey, item.sourceKey);
    assert.equal(review.reason, 'confirm');
  }
  assert.deepEqual([submissions, lookups, count(c.db, 'task_commands'), count(host.db, 'task_commands')], [1, 1, 1, 1]);
  c.db.exec("DELETE FROM task_records WHERE kind='command'; DELETE FROM task_commands");
  await assert.rejects(c.commands.reviewQueued(scope, ref(item), c.sources, lookup));
  assert.equal(lookups, 1);
});

test('lost queue head or damaged content cannot resurrect old staged revisions', async t => {
  const f = fixture(t).open(), item = await f.run(await f.prepare());
  f.clock.online = true;
  await f.run({ ...ref(item), action: 'claim', expectedRevision: 1 });
  f.db.exec("UPDATE task_queue_facts SET data=json_set(data,'$.state','staged') WHERE revision=2");
  await assert.rejects(f.run({ ...ref(item), action: 'claim', expectedRevision: 2 }));
  f.db.exec('DELETE FROM task_queue_facts WHERE revision=2');
  await assert.rejects(f.run({ ...ref(item), action: 'claim', expectedRevision: 1 }));
});

for (const fault of ['binding','orphan','busy','freeze']) test(`P5 review: fail closed on ${fault}`,async t=>{
  const f=fixture(t).open(),stage=await f.prepare(),first=await f.run(stage);
  f.clock.online=true;
  const claim=item=>f.run({...ref(item),action:'claim',expectedRevision:1});
  if(fault==='orphan') {
    const second=await f.run({...stage,operationId:'second',messageId:'next'});
    await claim(first);
    await assert.rejects(f.commands.send(scope,first.taskId,f.sources,assert.fail));
    assert.equal(count(f.db,'task_commands'),0);
    f.db.exec('DELETE FROM task_queue_items WHERE ordinal=1');
    await assert.rejects(claim(second));
    return;
  }
  if(fault==='binding') f.db.exec('DELETE FROM task_bindings');
  if(fault==='busy') f.target.running=true;
  if(fault==='freeze') {
    f.db.exec('CREATE TEMP TRIGGER skip BEFORE INSERT ON task_queue_freeze BEGIN SELECT RAISE(IGNORE); END');
    assert.throws(()=>f.service.queue.freeze());
    f.db.exec('DROP TRIGGER skip');
    f.service.queue.freeze();
  }
  await assert.rejects(claim(first));
});

test('P5 review: a pending structured question cannot be answered by a staged note',async t=>{
  const f=fixture(t).open();
  f.messages.set('question',{...f.messages.get('base'),source:'dsh',messageId:'question',options:[{id:'yes',text:'yes'}]});
  const stage=await f.prepare(['base','question']);
  await assert.rejects(f.run(stage),{code:'protocol/args-invalid'});
  assert.equal(count(f.db,'task_queue_items'),0);
});

for (const accepted of [false,true]) test(`P5 review: withdraw superseded note, preserve accepted predecessor=${accepted}`,async t=>{
  const f=fixture(t).open(),stage=await f.prepare(),item=await f.run(stage);
  f.clock.online=true;
  if(accepted) await f.commands.send(scope,item.taskId,f.sources,async command=>({
    requestId:new TaskJournal(f.db).status(command).requestId,phase:'accepted',sessionId:'session',
  }));
  const appended=await f.service.handle(scope,'bot/task/message',{taskId:item.taskId,messageIds:['next'],
    operationId:'append',expectedRevision:item.taskRevision},f.sources);
  assert.equal((await f.run({...ref(item),action:'get'})).reason,'context-changed');
  await assert.rejects(f.run({...ref(item),action:'claim',expectedRevision:1}));
  assert.equal((await f.run({...ref(item),action:'withdraw',expectedRevision:1,operationId:'discard'})).state,'withdrawn');
  const second=await f.run({...stage,messageId:'edit',operationId:'second',taskRevision:appended.revision});
  const claim=f.run({...ref(second),action:'claim',expectedRevision:1});
  if(accepted) await assert.rejects(claim);
  else assert.equal((await claim).state,'claimed');
});

test('P5 review: stop and expiry cannot suppress an original lookup, expiry never reopens access',async t=>{
  const f=fixture(t).open(),stage=await f.prepare();
  f.clock.online=true;
  const running=await f.commands.send(scope,stage.taskId,f.sources,async command=>({
    requestId:new TaskJournal(f.db).status(command).requestId,phase:'running',sessionId:'session',turnId:'7',sourceSeq:3,
  }));
  const item=await f.run(stage);
  await f.service.queue.pause(scope,item.taskId,'7',f.sources);
  f.clock.now=2000;
  const review=await f.commands.reviewQueued(scope,ref(item),f.sources,async()=>({...running,phase:'completed',sourceSeq:4}));
  assert.equal(review.state,'expired');
  assert.equal(review.original.phase,'completed');
  const another=await f.run({...stage,operationId:'later',messageId:'edit',expiresAt:3000});
  f.clock.now=999999;
  f.service.queue.expireDue();
  assert.equal(f.db.prepare(`SELECT json_extract(data,'$.state') AS state FROM task_queue_facts WHERE item_id=? ORDER BY revision DESC`).get(another.itemId).state,'expired');
  await assert.rejects(f.run({...ref(another),action:'get'}));
});

test('SIGKILL within stage commit leaves no fact or credential and preserves first ordinal', async t => {
  const { open, path } = fixture(t);
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./p5-queue-fixture.mjs', import.meta.url)),
    'interrupt-stage', path], { encoding: 'utf8', timeout: 15000 });
  assert.ifError(child.error);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  const request = JSON.parse(child.stdout);
  assert.equal(request.action, 'stage');
  const f = open();
  for (const name of ['task_queue_items','task_queue_facts','task_commands']) assert.equal(count(f.db,name),0);
  f.clock.online = false;
  const item = await f.run(request);
  assert.equal(item.ordinal, 1);
  assert.deepEqual(await f.run(request),item);
});

for (const takeover of [false,true]) test(`P5 claimed session cannot be reused through ${takeover ? 'takeover' : 'detach'}`, async t => {
  const f = fixture(t).open(), stage = await f.prepare(), item = await f.run(stage);
  f.clock.online = true;
  await f.run({ ...ref(item), action:'claim', expectedRevision:1 });
  const rpc = (method,args) => f.service.handle(scope,`bot/task/${method}`,args,f.sources);
  if (takeover) {
    f.clock.now = 400000;
    const messageIds = ['next'];
    const { routes:[{ routeId }] } = await rpc('resolve',{messageIds});
    const { contextId } = await rpc('context/build',{routeId,messageIds,operationId:'other-build'});
    const { taskId,digest,previewId } = await rpc('prepare',{routeId,contextId,actions:['inspect'],operationId:'other-prepare'});
    await assert.rejects(rpc('confirm',{taskId,digest,previewId,operationId:'other-confirm',decision:'allow'}),{code:'dsh/target-changed'});
  } else {
    await assert.rejects(rpc('detach',{taskId:item.taskId,operationId:'detach',expectedRevision:item.taskRevision}),{code:'dsh/target-changed'});
  }
  assert.equal(f.db.prepare('SELECT task_id FROM task_bindings').get().task_id,item.taskId);
});

test('P5 claimed context cannot be replaced by a direct append', async t => {
  const f = fixture(t).open(), item = await f.run(await f.prepare());
  f.clock.online = true;
  await f.run({ ...ref(item), action:'claim', expectedRevision:1 });
  await assert.rejects(f.service.handle(scope,'bot/task/message',{taskId:item.taskId,operationId:'append',
    messageIds:['next'],expectedRevision:item.taskRevision},f.sources),{code:'dsh/target-changed'});
  assert.equal((await f.run({...ref(item),action:'get'})).state,'claimed');
});

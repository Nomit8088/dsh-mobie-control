import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { TaskJournal, taskHash } from '../src/task-journal.ts';

for (const fault of ['extra','column','json','both','session','turn','sequence','phase','kind','unknown','bound']) {
  test(`persisted command rejects invalid ${fault} on read, duplicate and update`,t=>{
    const db=new DatabaseSync(':memory:');
    t.after(()=>db.close());
    const journal=new TaskJournal(db);
    const command={platformId:'p',accountId:'a',nodeId:'n',botId:'b',spaceId:'sp',hostId:'h',taskId:'t',
      commandId:'one',revision:1,kind:fault==='bound'?'bind':'message',payloadDigest:taskHash('test')};
    const {requestId}=journal.begin(command).receipt;
    const receipt={requestId,phase:'completed',sessionId:'s',turnId:'turn',sourceSeq:5};
    const bad={...receipt};
    if (fault==='extra') {bad.text='sensitive';assert.throws(()=>journal.record(command,bad),/invalid receipt/);}
    if (['column','both'].includes(fault)) db.exec("UPDATE task_commands SET request_id='wrong'");
    if (['json','both'].includes(fault)) bad.requestId='wrong';
    if (fault==='session') delete bad.sessionId;
    if (fault==='turn') delete bad.turnId;
    if (fault==='sequence') delete bad.sourceSeq;
    if (fault==='phase') bad.phase='made-up';
    if (fault==='kind') bad.phase='bound';
    if (fault==='unknown') bad.phase='unknown';
    if (fault==='bound') {bad.phase='bound';delete bad.sessionId;}
    db.prepare('UPDATE task_commands SET receipt=?').run(JSON.stringify(bad));
    for (const read of [()=>journal.status(command),()=>journal.begin(command),()=>journal.record(command,receipt)])
      assert.throws(read,/invalid persisted receipt/);
    assert.equal(db.isTransaction,false);
  });
}

test('ignored intent rolls back earlier occupancy changes',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const journal=new TaskJournal(db);
  db.exec(`CREATE TABLE occupancy(id TEXT); CREATE TEMP TRIGGER ignore_intent BEFORE INSERT ON task_commands
    BEGIN SELECT RAISE(IGNORE); END`);
  const command={platformId:'p',accountId:'a',nodeId:'n',botId:'b',spaceId:'sp',hostId:'h',taskId:'t',
    commandId:'one',revision:1,kind:'message',payloadDigest:taskHash('test')};
  assert.throws(()=>journal.begin(command,()=>db.exec("INSERT INTO occupancy VALUES('held')")),/invalid intent/);
  assert.equal(db.prepare('SELECT count(*) n FROM occupancy').get().n,0);
  assert.equal(journal.status(command),undefined);
});

for(const winner of ['accepted','newer','foreign','ignored'])test(`journal CAS revalidates ${winner}`,t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const journal=new TaskJournal(db);
  const command={platformId:'p',accountId:'a',nodeId:'n',botId:'b',spaceId:'sp',hostId:'h',taskId:'t',
    commandId:'one',revision:1,kind:'message',payloadDigest:taskHash('test')};
  const {requestId}=journal.begin(command).receipt;
  const incoming={requestId,phase:'running',sessionId:'s',turnId:'t',sourceSeq:2};
  const competing=winner==='accepted'?{requestId,phase:'accepted',sessionId:'s'}:
    {...incoming,turnId:winner==='foreign'?'other':'t',sourceSeq:3};
  if(winner==='ignored')db.exec('CREATE TEMP TRIGGER stall BEFORE UPDATE ON task_commands BEGIN SELECT RAISE(IGNORE); END');
  else {
    const other=new DatabaseSync(':memory:');
    const competingJournal=new TaskJournal(other);
    competingJournal.begin(command);
    competingJournal.record(command,competing);
    const raw=other.prepare('SELECT receipt FROM task_commands').get().receipt;
    other.close();
    db.exec(`CREATE TEMP TRIGGER race BEFORE UPDATE ON task_commands WHEN json_extract(OLD.receipt,'$.phase')='unknown'
    BEGIN UPDATE task_commands SET receipt='${raw}'; SELECT RAISE(IGNORE); END`);
  }
  if(winner==='ignored')assert.throws(()=>journal.record(command,incoming),/not committed/);
  else if(winner==='foreign')assert.throws(()=>journal.record(command,incoming),/invalid receipt/);
  else assert.deepEqual(journal.record(command,incoming),winner==='accepted'?incoming:competing);
  assert.equal(journal.status(command).phase,winner==='ignored'?'unknown':'running');
});

for(const phase of ['completed','failed','cancelled'])test(`${phase} retains original sequence across JSON reformat`,t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const journal=new TaskJournal(db);
  const command={platformId:'p',accountId:'a',nodeId:'n',botId:'b',spaceId:'sp',hostId:'h',taskId:'t',
    commandId:'one',revision:1,kind:'message',payloadDigest:taskHash('test')};
  const {receipt}=journal.begin(command);
  db.prepare('UPDATE task_commands SET receipt=?').run(JSON.stringify(receipt,null,2));
  const done={...receipt,phase,sessionId:'s',turnId:'t',sourceSeq:2};
  assert.deepEqual(journal.record(command,done),done);
  assert.deepEqual(journal.record(command,done),done);
  assert.throws(()=>journal.record(command,{...done,sourceSeq:999}),/conflicting/);
  assert.deepEqual(journal.status(command),done);
  db.exec("UPDATE task_commands SET receipt=json_set(receipt,'$.turnId','foreign','$.sourceSeq',5)");
  assert.throws(()=>journal.status(command),/invalid persisted/);
});

import { isTaskReceipt } from '../src/task-journal.ts';

test('r8 U1: cancelled permits turnless pre-turn cancellation with monotonic sourceSeq while preserving turn invariants',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const journal=new TaskJournal(db);
  const command={platformId:'p',accountId:'a',nodeId:'n',botId:'b',spaceId:'sp',hostId:'h',taskId:'t',
    commandId:'preturn',revision:1,kind:'message',payloadDigest:taskHash('queued-only')};
  const {receipt}=journal.begin(command);
  const queued={...receipt,phase:'queued',sessionId:'s',sourceSeq:0};
  const cancelled={...receipt,phase:'cancelled',sessionId:'s',sourceSeq:1};
  assert.equal(isTaskReceipt(command,queued),true);
  assert.equal(isTaskReceipt(command,cancelled),true);
  // Missing sourceSeq is still rejected on cancelled; running/completed/failed still require turnId.
  assert.equal(isTaskReceipt(command,{...receipt,phase:'cancelled',sessionId:'s'}),false);
  for(const phase of ['running','completed','failed']) {
    assert.equal(isTaskReceipt(command,{...receipt,phase,sessionId:'s',sourceSeq:1}),false);
  }
  assert.deepEqual(journal.record(command,queued),queued);
  // Same sequence as queued cannot become cancelled.
  assert.throws(()=>journal.record(command,{...cancelled,sourceSeq:0}),/conflicting receipt/);
  assert.deepEqual(journal.record(command,cancelled),cancelled);
  assert.deepEqual(journal.record(command,cancelled),cancelled);
  assert.deepEqual(journal.status(command),cancelled);
  // Adding a turnId or altering sequence on an already-cancelled turnless receipt conflicts.
  assert.throws(()=>journal.record(command,{...cancelled,turnId:'1'}),/conflicting receipt/);
  assert.throws(()=>journal.record(command,{...cancelled,sourceSeq:2}),/conflicting receipt/);

  // A started turn (running with turnId) can never be overwritten by a turnless cancelled receipt.
  const started={...command,commandId:'started'};
  const {receipt:r2}=journal.begin(started);
  const running={...r2,phase:'running',sessionId:'s',turnId:'1',sourceSeq:2};
  assert.deepEqual(journal.record(started,running),running);
  assert.throws(()=>journal.record(started,{...r2,phase:'cancelled',sessionId:'s',sourceSeq:3}),/invalid receipt/);
});

test('joined command evidence rejects swapped row IDs, owners, payloads and damaged receipts', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const journal = new TaskJournal(db);
  const command = { platformId: 'p', accountId: 'a', nodeId: 'n', botId: 'b', spaceId: 'sp', hostId: 'h',
    taskId: 't', commandId: 'one', revision: 2, kind: 'message', payloadDigest: taskHash('test') };
  const { receipt } = journal.begin(command);
  const row = db.prepare('SELECT * FROM task_commands').get();
  assert.deepEqual(journal.verifyStoredReceipt(command, row), receipt);
  for (const field of Object.keys(row)) {
    assert.throws(() => journal.verifyStoredReceipt(command, { ...row, [field]: 'swapped' }));
  }
  for (const key of ['accountId', 'platformId', 'nodeId', 'spaceId', 'hostId', 'taskId', 'botId']) {
    assert.throws(() => journal.verifyStoredReceipt({ ...command, [key]: 'other' }, row));
  }
  assert.deepEqual(journal.status(command), receipt);
});

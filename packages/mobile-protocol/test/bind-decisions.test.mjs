import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { BIND_REFUSAL_VERSION, TaskJournal, isBindCandidate, isTaskReceipt, taskHash, bindRefusalProof } from '../lib/task-journal.js';

const channel = {authenticated:true,nodeVersion:BIND_REFUSAL_VERSION,hostVersion:BIND_REFUSAL_VERSION};
const scope = {platformId:'platform',accountId:'owner',nodeId:'node',botId:'bot',spaceId:'space',deviceEpoch:1};
const target = {hostId:'mac',workspaceId:'repo',projectId:'demo',versionFamily:'v1',grantEpoch:1};
const payload = {scope,target,grantId:'g',actions:['inspect'],contextId:'ctx',contextDigest:taskHash([]),expiresAt:1000};
const command = {platformId:'platform',accountId:'owner',nodeId:'node',botId:'bot',spaceId:'space',hostId:'mac',
  kind:'bind',taskId:'t',commandId:taskHash(['t','bind','initial']),revision:1,payloadDigest:taskHash(payload)};
function open(t,side) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA user_version=77');
  const journal = new TaskJournal(db);
  const bind = {side,channel,payload};
  const id = journal.begin(command,undefined,bind).receipt.requestId;
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,77);
  return {db,journal,id,bind,store:journal.bindDecisions};
}

test('atomic creation fence, one original caller, no refusal after entering create or after bound', t => {
  const {db,journal,id,store,bind} = open(t,'host');
  const other = new TaskJournal(db);
  assert.equal(other.begin(command,undefined,bind).fresh,false);
  assert.throws(() => other.bindDecisions.decide(command,id,'busy'));
  assert.equal(store.decide(command,id,'creating'),true);
  assert.throws(() => store.decide(command,id,'busy'));
  assert.equal(store.proof(command,id,channel),null);
  journal.record(command,{requestId:id,phase:'bound',sessionId:'s'});
  assert.equal(other.bindDecisions.proof(command,id,channel),null);
  assert.throws(() => other.bindDecisions.decide(command,id,'unverified'));
});

test('failed decision writes and failed pending inserts do not allow create', t => {
  const {db,journal,id,store,bind} = open(t,'host');
  db.exec(`CREATE TRIGGER fail_change BEFORE UPDATE ON task_bind_decisions_v1 BEGIN SELECT RAISE(ABORT,'disk'); END`);
  assert.throws(() => store.decide(command,id,'creating'),/disk/);
  assert.equal(store.proof(command,id,channel),null);
  const other = {...command,commandId:'other'};
  assert.throws(() => journal.begin(other,undefined,bind),/disk/);
  assert.equal(journal.status(other),undefined);
});

test('proof bound to original coordinates, no legacy receipt, no altered target, command, authorization or persisted row', t => {
  const {db,id,store,journal} = open(t,'host');
  const node = open(t,'node');
  assert.equal(store.decide(command,id,'busy'),false);
  const proof = store.proof(command,id,channel);
  assert.equal(isBindCandidate(command,proof,channel),true);
  assert.equal(isBindCandidate(command,proof),false);
  assert.equal(isTaskReceipt(command,proof),false);
  assert.throws(() => journal.record(command,proof));
  assert.throws(() => journal.record(command,{requestId:id,phase:'bound',sessionId:proof.sessionId}));
  assert.throws(() => store.decide(command,id,'creating'));
  for (const key of Object.keys(command)) {
    const changed = {...command,[key]:key === 'revision' ? 2 : 'other'};
    assert.equal(isBindCandidate(changed,proof,channel),false,key);
  }
  for (const obj of [scope,target,payload]) for (const key of Object.keys(obj)) {
    const changed = {...obj,[key]:typeof obj[key] === 'number' ? 2 : 'other'};
    const body = obj === payload ? changed : {...payload,[obj === scope ? 'scope' : 'target']:changed};
    assert.equal(node.store.observe(command,id,body,channel,proof),undefined,key);
  }
  assert.deepEqual(node.store.observe(command,id,payload,channel,proof),proof);
  assert.throws(() => node.journal.record(command,{requestId:id,phase:'bound',sessionId:proof.sessionId}));
  assert.equal(new TaskJournal(node.db).bindDecisions.observe(command,id,payload,channel,proof),undefined);
  db.exec('UPDATE task_bind_decisions_v1 SET seq=123');
  assert.throws(() => store.proof(command,id,channel));
});

test('different valid refusal permanently freezes observation, legacy intents never upgraded retroactively', t => {
  const host = open(t,'host'), node = open(t,'node');
  const {id} = host;
  host.store.decide(command,id,'unverified');
  const proof = host.store.proof(command,id,channel);
  const ctx = {...channel,command,original:proof,payload,targetDigest:taskHash(target)};
  const alternate = bindRefusalProof(ctx,{...proof,sourceSeq:2});
  assert.ok(alternate);
  const observe = reply => new TaskJournal(node.db).bindDecisions.observe(command,id,payload,channel,reply);
  assert.deepEqual(observe(proof),proof);
  assert.equal(observe(alternate),undefined);
  assert.equal(observe(proof),undefined);
  const legacy = new DatabaseSync(':memory:');
  t.after(() => legacy.close());
  const journal = new TaskJournal(legacy);
  journal.begin(command);
  assert.equal(journal.begin(command,undefined,node.bind).fresh,false);
  assert.equal(journal.bindDecisions.observe(command,id,payload,channel,proof),undefined);
});

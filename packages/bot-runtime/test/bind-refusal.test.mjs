import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskJournal, BIND_REFUSAL_VERSION, taskHash } from '@dsh-mobile/protocol/task-journal';
import { HostCommands } from '../../dsh-mobile-bridge/lib/task-host.js';
import { createDshTaskLookup } from '../lib/dsh-task-call.js';
import { openQueue, scope } from './p5-queue-fixture.mjs';

const bindChannel = Object.freeze({authenticated:true,hostVersion:BIND_REFUSAL_VERSION,nodeVersion:BIND_REFUSAL_VERSION});
async function fixture(t, outcome, channel = bindChannel) {
  const dir = mkdtempSync(join(tmpdir(),'bind-'));
  const counts = {intent:0,create:0,submit:0,delivery:0,status:0};
  let node, db, host, ref, original;
  const adapter = {
    authorize(command, payload, actor) {
      assert.deepEqual(actor,scope);
      if (original) assert.deepEqual(command,original);
      node.sources.assertAccess();
    },
    async canRefuse() { return counts.create === 0; },
    async bind(command,requestId,payload,decide) {
      counts.intent++;
      original = structuredClone(command);
      ref = {taskId:command.taskId,commandId:command.commandId,requestId};
      if (outcome === 'pending') throw Error('interrupted');
      if (outcome === 'revoked') node.clock.allowed = false;
      if (!decide(outcome === 'revoked' ? 'busy' : outcome)) return null;
      counts.create++;
      throw Error('lost create response');
    },
    async evidence() {},
    async submit() { counts.submit++; throw Error('unexpected submit'); },
  };
  function open() {
    db?.close(); node?.db.close();
    node = openQueue(join(dir,'node.db'));
    delete node.target.sessionId;
    db = new DatabaseSync(join(dir,'host.db'));
    host = new HostCommands(new TaskJournal(db),adapter,channel);
  }
  open();
  t.after(() => { node.db.close(); db.close(); });
  const {taskId} = await node.prepare();
  node.clock.online = true;
  const send = (map = x => x) => node.commands.send(scope,taskId,node.sources,Object.assign(async (command,payload,status) => {
    counts[status ? 'status' : 'delivery']++;
    return map(await host.run(command,payload,status,scope));
  },{bindChannel:channel}));
  const status = (map = x => x, auth = channel, key = ref) => node.commands.status(scope,key,node.sources,Object.assign(async (command,id) => {
    counts.status++;
    assert.equal(id,ref.requestId);
    return map(await host.run(command,undefined,true,scope));
  },{bindChannel:auth}));
  return {open,counts,send,status,adapter,get node(){return node;},get ref(){return ref;}};
}
for (const outcome of ['busy','unverified','pending','creating','revoked']) {
  test(`durable ${outcome} after intent, lost response, explicit lookup only`, async t => {
    const f = await fixture(t,outcome);
    await assert.rejects(f.send(() => { throw Error('lost response'); }));
    f.open();
    for (const result of [await f.status(),await f.send(),await f.status()]) {
      assert.equal(result.phase,'unknown');
      assert.equal(result.bindRefusal?.refusal,['busy','unverified'].includes(outcome) ? outcome : undefined);
    }
    assert.deepEqual(f.counts,{intent:1,create:Number(outcome==='creating'),submit:0,delivery:1,status:3});
    t.diagnostic(JSON.stringify({outcome,...f.counts,retries:0}));
  });
}

test('concurrent first call, old receipts, invalid auth and changed coordinates cannot grant a refusal',async t => {
  const f = await fixture(t,'busy');
  const results = await Promise.allSettled([f.send(),f.send()]);
  assert.equal(f.counts.delivery,1);
  const proof = results.find(r => r.value?.bindRefusal)?.value.bindRefusal;
  assert.equal(proof.refusal,'busy');
  for (const key of Object.keys(proof)) {
    const invalid = {...proof,[key]:key === 'sourceSeq' ? 2 : 'changed'};
    if (key === 'requestId' || key === 'phase') await assert.rejects(f.status(() => invalid));
    else assert.equal((await f.status(() => invalid)).bindRefusal,undefined,key);
  }
  for (const old of [null,{phase:'cancelled',requestId:proof.requestId},{phase:'unknown',requestId:proof.requestId}]) {
    assert.equal((await f.status(() => old)).bindRefusal,undefined);
  }
  for (const auth of [{},{...bindChannel,authenticated:false},{...bindChannel,nodeVersion:'old'},{...bindChannel,hostVersion:'old'}]) {
    assert.equal((await f.status(x=>x,auth)).bindRefusal,undefined);
  }
  const n = f.counts.status;
  for (const key of Object.keys(f.ref)) await assert.rejects(f.status(undefined,undefined,{...f.ref,[key]:taskHash(key)}));
  f.node.target.grantEpoch++;
  await assert.rejects(f.status());
  assert.equal(f.counts.status,n);
});

test('revocation after asynchronous host absence check or while returning to node suppresses proof',async t => {
  const f = await fixture(t,'unverified');
  f.adapter.canRefuse = async () => { f.node.clock.allowed = false; return true; };
  await assert.rejects(f.send());
  f.node.clock.allowed = true;
  f.adapter.canRefuse = async () => true;
  await assert.rejects(f.status(x => { f.node.clock.allowed = false; return x; }));
  assert.equal(f.counts.create,0);
});

test('reauthorized live epoch cannot query the original intent on the new grant',async t => {
  const f = await fixture(t,'busy');
  const {bindRefusal} = await f.send();
  assert.equal(bindRefusal.refusal,'busy');
  let dials = 0;
  const lookup = createDshTaskLookup({scope,bindChannel,resolveGrantEpoch:()=>2,
    authorize(){},signal:new AbortController().signal,dial(){ dials++; throw Error('unexpected'); }});
  await assert.rejects(f.node.commands.status(scope,f.ref,f.node.sources,lookup),{code:'dsh/result-unknown'});
  assert.equal(dials,0);
  f.adapter.canRefuse = async () => false;
  await assert.rejects(f.status(),{code:'dsh/result-unknown'});
  assert.equal(f.counts.submit,0);
});

test('bound after a valid refusal freezes the node even after reopen', async t => {
  const f = await fixture(t,'busy');
  const {bindRefusal:proof} = await f.send();
  await assert.rejects(f.status(() => ({phase:'bound',requestId:proof.requestId,sessionId:proof.sessionId})));
  f.open();
  assert.equal((await f.status()).bindRefusal,undefined);
  assert.equal(f.counts.submit,0);
});

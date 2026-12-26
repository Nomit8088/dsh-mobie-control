import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL } from '@dsh-mobile/protocol';
import { PersonalQueue } from '../lib/personal-queue.js';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { appClientFor, connectWs, createTaskServerFixture } from './p456-transport-fixture.mjs';

const target = {hostId: `h_${'1'.repeat(32)}`, sessionId: 'sessionA'};
const actor = {nodeId: 'node', accountId: 'owner', botId: 'only',
  context: {personal: true, dshDispatch: true, negotiatedCaps: [BOT_CAP_PERSONAL, BOT_CAP_DSH_DISPATCH]},
  scope: {permissions: {dshDispatch: true}}};
const enqueue = (n, text='继续') => ({action: 'enqueue', id: `message_${n}`, text});
const list = {action: 'list'};
function fixture(t, path=':memory:') {
  const host = {epoch: 'a', state: 'idle', nativePending: false, cursor: 'c1', sends: [], stops: [], reads: [],
    personalEpoch: () => host.epoch,
    async personal(s, hostId, request, signal, expected) {
      assert.equal(expected, host.epoch);
      assert.equal(hostId, target.hostId);
      assert.equal(s.botId, actor.botId);
      assert.equal(signal.aborted, false);
      if (request.action === 'observe') {
        host.reads.push(request);
        await host.observe?.(request);
        return {observation: {state: host.state, cursor: host.cursor, nativePending: host.nativePending,
          ...(host.interruption ? {interruption: host.interruption} : {}), ...(host.location ? {location: host.location} : {}),
          ...(request.requestId ? {requestId: request.requestId} : {}),
          ...(host.completedId ? {completedId: host.completedId} : {}), ...(host.endedId ? {endedId: host.endedId} : {})},
          ...(host.command ? {command: host.command} : {})};
      }
      if (request.action === 'send') {
        host.sends.push(request);
        host.state = 'running';
        await host.send?.();
      } else host.stops.push(request);
      return {accepted: true};
    }};
  const db = new DatabaseSync(path);
  const queue = new PersonalQueue(db);
  queue.attach(host);
  t.after(async () => { await queue.close(); db.close(); });
  const rpc = (r, s=actor) => queue.request(s, {...target, ...r});
  return {host, db, queue, rpc};
}

test('drain waits for queued receipt inspection and does not start the next send', async t => {
  const {host, db, queue, rpc} = fixture(t);
  const held = Promise.withResolvers();
  let serving = true;
  await rpc(enqueue(1));
  db.prepare(`INSERT INTO personal_inspect_outbox (dispatch_id,actor,binding,outcome,wake)
    VALUES('ended',?,'{}','completed',0)`).run(JSON.stringify(actor));
  queue.configConsumer = { active: () => false, onEnded: () => held.promise };
  queue.start(() => serving);
  const tick = queue.tick();
  try {
    assert.equal(queue.hasActiveJob, true);
    serving = false;
  } finally { held.resolve('settled'); }
  await tick;
  assert.equal(queue.hasActiveJob, false);
  assert.equal(host.sends.length, 0);
  serving = true;
  await queue.tick();
  assert.equal(host.sends.length, 1);
});

test('P4 personal records the original item across restart, not the later thread or desktop turn',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'p4-queue-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,'queue.sqlite');
  const owner = {...actor,authEpoch:{botGrant:3},scope:{...actor.scope,botGrantEpoch:3,threadId:'topic'}};
  const item = turn=>({...target,action:'enqueue',id:taskHash(['personal',actor.accountId,actor.botId,turn]),text:'private'});
  const events=[];
  const first=fixture(t,path);
  first.queue.onObservation=e=>{assert.ok(first.db.isTransaction);events.push(e);};
  await first.queue.request(owner,item('a'),undefined,'a');
  await first.queue.request(owner,item('a'),undefined,'a');
  await first.queue.tick();
  const id=first.host.sends[0].requestId;
  await first.queue.close();
  const second=fixture(t,path);
  second.queue.onObservation=e=>events.push(e);
  const later={...owner,scope:{...owner.scope,threadId:'other'}};
  second.host.state='running';
  await second.rpc(list,later);
  second.host.completedId=id;
  await second.rpc(list,later);
  assert.deepEqual(events.map(e=>e.phase),['waiting','sending','accepted','running','turn_end']);
  assert.ok(events.every(e=>e.requestId===id && e.threadId==='topic' && e.sourceMessageId==='user:a' && e.botGrantEpoch===3));
  assert.equal(second.host.sends.length,0);
  assert.ok(!JSON.stringify(events).includes('private'));
  const view=await second.queue.request(later,item('b'),undefined,'b');
  await second.rpc({action:'edit',revision:view.revision,id:item('b').id,text:'new'},later);
  assert.deepEqual(events.slice(-2).map(e=>[e.threadId,e.phase]),[['other','waiting'],['other','removed']]);
  await second.queue.request(later,item('c'));
  assert.equal(events.length,7);
});

test('P4 origin projection and personal intent roll back together before delivery',async t=>{
  const {queue,host,db}=fixture(t);
  const s={...actor,authEpoch:{botGrant:3},scope:{...actor.scope,botGrantEpoch:3,threadId:'origin'}};
  const input={...target,action:'enqueue',id:taskHash(['personal',actor.accountId,actor.botId,'x']),text:'task'};
  queue.onObservation=()=>{throw new Error('rollback');};
  await assert.rejects(queue.request(s,input,undefined,'x'),/rollback/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM personal_receipts').get().n,0);
  await queue.tick();assert.equal(host.sends.length,0);
  const events=[];
  queue.onObservation=e=>events.push(e);
  await queue.request(s,input,undefined,'x');
  await queue.tick();
  host.endedId=host.sends[0].requestId;
  host.state='completed';
  await queue.request(s,{...target,action:'list'});
  assert.deepEqual(events.map(e=>e.phase),['waiting','sending','accepted','interrupted']);
});

test('personal: one durable intent, exact original, consecutive identical text and native priority', async t => {
  const {host, rpc, queue} = fixture(t);
  const original = enqueue(1, '   原文\n');
  const first = await rpc(original);
  assert.deepEqual(await rpc(original), first);
  await assert.rejects(rpc(enqueue(1, '原文')));
  await assert.rejects(rpc({...original, sessionId: 'sessionB'}));
  await rpc(enqueue(2));
  await rpc(enqueue(3));
  await queue.tick(); // no connected phone
  assert.equal(host.sends[0].text, original.text);
  const id = host.sends[0].requestId;
  for (const state of ['running', 'waiting']) { host.state = state; await rpc(list); }
  host.completedId = id;
  host.state = 'running'; // desktop X now owns the turn
  await rpc(list);
  host.state = 'completed'; host.nativePending = true;
  await rpc(list);
  assert.equal(host.sends.length, 1);
  host.nativePending = false;
  await rpc(list);
  assert.equal(host.sends.length, 2);
  host.completedId = host.sends[1].requestId;
  host.state = 'completed';
  await rpc(list); await rpc(list);
  assert.equal(host.sends.length, 3);
  assert.notEqual(host.sends[1].requestId, host.sends[2].requestId);
  assert.equal((await rpc(original)).items.length, 1);
});

test('personal: only editable before claim, pause, remove, resume, stale edits, clear, and retained intent', async t => {
  const {rpc, host} = fixture(t);
  const a = await rpc(enqueue(1));
  const b = await rpc(enqueue(2));
  await assert.rejects(rpc({action:'clear', revision:a.revision}));
  const c = await rpc({action:'edit', id:enqueue(1).id, text:'edited', revision:b.revision});
  const d = await rpc({action:'remove', id:enqueue(2).id, revision:c.revision});
  await rpc({action:'pause', revision:d.revision});
  const paused = await rpc(list);
  assert.equal(host.sends.length, 0);
  await rpc({action:'resume', revision:paused.revision});
  const active = await rpc(list);
  assert.equal(host.sends[0].text, 'edited');
  await assert.rejects(rpc({action:'edit', id:enqueue(1).id, text:'late', revision:active.revision}));
  const e = await rpc(enqueue(3));
  const clear = await rpc({action:'clear', revision:e.revision});
  assert.deepEqual(clear.items.map(i=>i.id), [enqueue(1).id]);
  assert.deepEqual(await rpc(enqueue(3)), clear);
});

for (const state of ['failed','stopped','unknown','conflict']) test(`personal: frozen on ${state}, no leap over uncertain head`, async t => {
  const {rpc, host} = fixture(t);
  await rpc(enqueue(1)); await rpc(enqueue(2)); await rpc(list);
  host.state = state;
  const terminal = ['failed','stopped'].includes(state);
  if (terminal) host.endedId = host.sends[0].requestId;
  let v = await rpc(list);
  assert.equal(v.paused, true);
  assert.equal(host.sends.length, 1);
  if (terminal) {
    assert.equal(v.items[0].id, enqueue(2).id);
    await rpc({action:'resume',revision:v.revision});
    await rpc(list);
    assert.equal(host.sends.length, 2);
  } else {
    host.state = 'completed';
    v = await rpc(list);
    await assert.rejects(rpc({action:'resume',revision:v.revision}));
    assert.equal(host.sends.length, 1);
    assert.equal(v.items[0].state, 'unknown');
  }
});

test('personal: stop is online-only, rechecks current cursor, no blind cancellation or replay', async t => {
  const {rpc, host} = fixture(t);
  host.state = 'running';
  const initial = await rpc(list);
  await rpc(enqueue(1));
  await assert.rejects(rpc({action:'stop',revision:initial.revision}));
  const current = await rpc(list);
  host.cursor = 'newTurn';
  await assert.rejects(rpc({action:'stop',revision:current.revision}));
  assert.equal(host.stops.length, 0);
  const next = await rpc(list);
  const stop = {action:'stop',revision:next.revision};
  assert.equal((await rpc(stop)).paused,true);
  await assert.rejects(rpc(stop));
  assert.equal(host.stops.length, 1);
  host.state='completed'; await rpc(list);
  assert.equal(host.sends.length,0);
});

test('personal: stop checks the original request even when a native turn has the same observed cursor', async t => {
  const {rpc,host} = fixture(t);
  await rpc(enqueue(1)); await rpc(list);
  const running = await rpc(list);
  const id = host.sends[0].requestId;
  host.completedId = id;
  await assert.rejects(rpc({action:'stop',revision:running.revision}), {code:'dsh/target-changed'});
  assert.equal(host.reads.at(-1).requestId,id);
  assert.equal(host.stops.length,0);
  assert.equal((await rpc(list)).paused,true);
});

test('personal: stop requires a clean live observation and never retries a lost response', async t => {
  const {rpc,host,queue} = fixture(t);
  await rpc(enqueue(1)); await rpc(list);
  host.nativePending = true;
  const running = await rpc(list);
  await assert.rejects(rpc({action:'stop',revision:running.revision}));
  assert.equal(host.stops.length,0);
  host.nativePending = false;
  const current = await rpc(list);
  const call = host.personal;
  host.personal = async (...args) => {
    const reply = await call(...args);
    if (args[2].action === 'stop') throw new Error('response lost');
    return reply;
  };
  await assert.rejects(rpc({action:'stop',revision:current.revision}),/response lost/);
  await queue.tick();
  assert.equal((await rpc(list)).paused,true);
  assert.equal(host.stops.length,1);
});

test('personal: concurrent enqueue cannot erase a failed observation', async t => {
  const {rpc,host,queue} = fixture(t);
  await rpc(enqueue(1));
  host.observe = async () => { await rpc(enqueue(2)); throw new Error('offline'); };
  await queue.tick();
  host.observe = undefined;
  const view = await rpc(list);
  assert.equal(view.paused,true);
  assert.deepEqual(view.items.map(i=>i.state),['waiting','waiting']);
  assert.equal(host.sends.length,0);
  await rpc({action:'resume',revision:view.revision});
  await queue.tick();
  assert.equal(host.sends.length,1);
});

test('personal: unreadable records cannot starve the next healthy queue', async t => {
  const {rpc,host,queue,db} = fixture(t);
  for (let n=0; n<8; n++) db.prepare('INSERT INTO personal_queues VALUES(?,?,?,?,?)').run(`bad${n}`,'only','owner','{',0);
  await rpc(enqueue(1));
  await queue.tick(); await queue.tick();
  assert.equal(host.sends.length,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM personal_queues WHERE data='{'").get().n,8);
});

test('personal: a later completion cannot mask an interruption or workspace change', async t => {
  const {rpc,host} = fixture(t);
  Object.assign(host,{state:'waiting',interruption:'none',location:'original'});
  await rpc(enqueue(1)); await rpc(list);
  Object.assign(host,{state:'completed',interruption:'cancelled'});
  const paused = await rpc(list);
  assert.equal(paused.reason,'interrupted');
  assert.equal(host.sends.length,0);
  await rpc({action:'resume',revision:paused.revision});
  host.location = 'moved';
  const moved = await rpc(list);
  assert.equal(moved.state,'unknown');
  await assert.rejects(rpc({action:'resume',revision:moved.revision}));
  host.location = 'original';
  const restored = await rpc(list);
  assert.equal(restored.paused,true);
  assert.equal(host.sends.length,0);
  await rpc({action:'resume',revision:restored.revision}); await rpc(list);
  assert.equal(host.sends.length,1);
});

test('personal: revocation during live stop verification prevents cancellation and freezes the suffix', async t => {
  const {rpc,host,queue} = fixture(t);
  await rpc(enqueue(1)); await rpc(enqueue(2)); await rpc(list);
  const running = await rpc(list);
  host.observe = () => { host.epoch = 'other-grant'; };
  await assert.rejects(rpc({action:'stop',revision:running.revision}));
  await queue.tick();
  await assert.rejects(rpc(list));
  assert.equal(host.stops.length,0);
  assert.equal(host.sends.length,1);
});

test('personal: revoke, invalid target, group and missing capability never send', async t => {
  const {rpc, host, queue} = fixture(t);
  await assert.rejects(rpc(enqueue(1), {...actor,groupScope:{}}));
  await assert.rejects(rpc(enqueue(1), {...actor,context:{}}));
  await assert.rejects(rpc({...enqueue(1),hostId:'wrong'}));
  await rpc(enqueue(1));
  host.observe = () => { host.epoch = 'revoked'; };
  await queue.tick();
  await assert.rejects(rpc(list));
  assert.equal(host.sends.length,0);
});

test('personal: a new login can reconcile the original session but cannot silently continue', async t => {
  const {rpc, host, db, queue} = fixture(t);
  const next = {...actor, loginSessionId:'new-login'};
  await rpc(enqueue(1), {...actor, secret:'not-for-storage',context:{...actor.context,pendingConfirmations:['not-for-storage']}});
  assert.doesNotMatch(db.prepare('SELECT data FROM personal_queues').get().data,/not-for-storage/);
  await assert.rejects(rpc(enqueue(2),next));
  const frozen = await rpc(list,next);
  assert.equal(frozen.paused,true);
  assert.equal(frozen.items[0].id,enqueue(1).id);
  assert.equal(host.sends.length,0);
  await rpc({action:'resume',revision:frozen.revision},next);
  await queue.tick();
  assert.equal(host.sends.length,1);
});

test('personal: stale observation is discarded on concurrent edit and pause', async t => {
  const {rpc, host, queue} = fixture(t);
  const a = await rpc(enqueue(1));
  host.observe = async () => {
    const b = await rpc({action:'edit', id:enqueue(1).id,text:'updated',revision:a.revision});
    await rpc({action:'pause', revision:b.revision});
    host.observe = undefined;
  };
  await queue.tick();
  assert.equal(host.sends.length,0);
  assert.equal((await rpc(list)).items[0].text,'updated');
});

test('personal: Web commands require exact target, revision and supported operation, ack survives replay', async t => {
  const {host,rpc} = fixture(t);
  await rpc(enqueue(1));
  host.state = 'running';
  const v = await rpc(list);
  host.command = {id:'command_1', request:{...target,action:'edit',id:enqueue(1).id,text:'web',revision:v.revision}};
  const edited = await rpc(list);
  assert.equal(edited.items[0].text, 'web');
  assert.deepEqual(await rpc(list),edited);
  assert.equal(host.reads.at(-1).ack, 'command_1');
  host.command = {id:'command_2', request:{...target,action:'clear',revision:v.revision}};
  assert.equal((await rpc(list)).items.length,1);
  host.command = {id:'command_3', request:{...target,action:'clear',revision:edited.revision,sessionId:'other'}};
  assert.equal((await rpc(list)).items.length,1);
  host.command = {id:'command_4', request:{...target,...enqueue(2)}};
  assert.equal((await rpc(list)).items.length,1);
  assert.equal(host.sends.length,0);
});

test('personal: restart while sending and concurrent consumer use original ID, never repeat host write', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,'ledger.sqlite');
  const a = fixture(t,path);
  await a.rpc(enqueue(1)); await a.rpc(enqueue(2));
  let b;
  a.host.send = async () => {
    b = fixture(t,path);
    b.host.state='running';
    await b.rpc(list);
    throw new Error('response lost');
  };
  await a.queue.tick();
  assert.equal(a.host.sends.length,1);
  const original = a.host.sends[0].requestId;
  assert.equal(b.host.reads[0].requestId,original);
  assert.equal(b.host.sends.length,0);
  b.host.state = 'completed';
  b.host.completedId = original;
  const v = await b.rpc(list);
  assert.equal(v.paused,true);
  assert.deepEqual(v.items.map(i=>i.id),[enqueue(2).id]);
  await b.rpc({action:'resume',revision:v.revision});
  await b.rpc(list);
  assert.equal(b.host.sends.length,1);
  assert.notEqual(b.host.sends[0].requestId,original);
});

for (const point of ['sending','accepted','unknown']) test(`personal: SIGKILL at ${point} preserves the original and fences the suffix`, async t => {
  const dir = mkdtempSync(join(tmpdir(),'personal-crash-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const requests = [enqueue(1,'original'),enqueue(2,'suffix')].map(r=>({...target,...r}));
  const child = fileURLToPath(new URL('./personal-queue-crash-child.mjs',import.meta.url));
  const result = spawnSync(process.execPath,[child],{timeout:15000,encoding:'utf8',input:JSON.stringify({dir,point,actor,requests})});
  assert.ifError(result.error);
  assert.equal(result.signal,'SIGKILL',result.stderr);
  const original = JSON.parse(readFileSync(join(dir,'host.jsonl'),'utf8'));
  assert.equal(original.action,'send');
  assert.equal(original.text,'original');
  const {rpc,db,host} = fixture(t,join(dir,'ledger.sqlite'));
  const saved = JSON.parse(db.prepare('SELECT data FROM personal_queues').get().data).view;
  assert.deepEqual(saved.items.map(i=>i.state),[point,'waiting']);
  assert.deepEqual(await rpc(requests[0]),saved);
  host.state = 'running';
  await rpc(list);
  assert.equal(host.reads[0].requestId,original.requestId);
  if (point === 'accepted') {
    host.state = 'waiting';
    host.nativePending = true;
    const waiting = await rpc(list);
    assert.deepEqual(waiting.items.map(i=>i.state),['accepted','waiting']);
    await assert.rejects(rpc({action:'stop',revision:waiting.revision}),{code:'dsh/target-changed'});
    assert.equal(host.stops.length,0);
    host.nativePending = false;
  }
  if (point === 'unknown') {
    host.state = 'completed';
    host.completedId = 'unrelated';
    const blocked = await rpc(list);
    assert.equal(blocked.items[0].state,'unknown');
    await assert.rejects(rpc({action:'resume',revision:blocked.revision}),{code:'dsh/result-unknown'});
    await assert.rejects(rpc({action:'remove',id:enqueue(1).id,revision:blocked.revision}),{code:'dsh/target-changed'});
  }
  host.state = 'completed';
  host.completedId = original.requestId;
  const reconciled = await rpc(list);
  assert.deepEqual(reconciled.items.map(i=>i.id),[enqueue(2).id]);
  assert.equal(reconciled.paused,point === 'unknown');
  assert.equal(host.sends.length,0);
  if (reconciled.paused) {
    await rpc(list);
    assert.equal(host.sends.length,0);
    await rpc({action:'resume',revision:reconciled.revision});
  }
  delete host.completedId;
  await rpc(list); await rpc(list);
  assert.deepEqual(host.sends.map(r=>r.text),['suffix']);
  assert.notEqual(host.sends[0].requestId,original.requestId);
});

test('personal: sealed work outlives phone lease only, does not renew a session or bypass revocation', async t => {
  const f = await createTaskServerFixture(t, { personalQueue: true });
  const {ledger, dshDispatch, hostId} = f;
  const {admission} = dshDispatch.options;
  const queue = ledger.personal;
  queue.attach(dshDispatch);
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const accepted = await ws.handshake(appClientFor(f), [BOT_CAP_CORE,BOT_CAP_DSH_DISPATCH,BOT_CAP_PERSONAL]);
  assert.equal(accepted.t,'bot/accepted');
  // Shorten the mobile lease only, keeping the real signed policy, login and device binding.
  const request = queue.request.bind(queue);
  queue.request = (session, args, signal) => request({...session, leaseExpiresAt:f.now + 1}, args, signal);
  const result = await ws.rpc('bot/personal',{...target,hostId,...enqueue(1)});
  assert.equal(result.ok,true,JSON.stringify(result));
  ws.close();
  admission.getEffectiveTime = () => ({now:f.now+2, trusted:true, lastTrustedNow:f.now});
  const original = dshDispatch.personal.bind(dshDispatch);
  const actions = [];
  let captured;
  dshDispatch.personal = async (session, host, args, signal, expected) => {
    captured = session;
    assert.equal(session.getSignedLease,undefined);
    assert.equal(admission.checkRuntimeAccess(session).allowed,false);
    assert.equal(admission.checkPersonalQueueAccess(session).allowed,true);
    assert.equal(admission.checkPersonalQueueAccess({...session}).allowed,false);
    assert.equal(dshDispatch.usable(session),false);
    await assert.rejects(original(session, host, {action:'stop',botId:session.botId,sessionId:target.sessionId,cursor:'x'},signal,expected),{code:'permission/denied'});
    await assert.rejects(original(session, host, {...args},signal,expected),{code:'permission/denied'});
    actions.push(args.action);
    return args.action === 'observe' ? {observation:{state:'idle',cursor:'live',nativePending:false}} : {accepted:true};
  };
  await queue.tick();
  assert.deepEqual(actions,['observe','send']);
  assert.equal(admission.checkPersonalQueueAccess(captured).allowed,false);
  assert.equal(captured.leaseExpiresAt,f.now+1);
  f.revokeDsh();
  await queue.tick();
  assert.deepEqual(actions,['observe','send']);
});

test('personal: negotiated owner websocket path is independent from task v2', async t => {
  const f = await createTaskServerFixture(t, { personalQueue: true });
  f.ledger.personal.attach(f.dshDispatch);
  f.dshDispatch.personal = async () => ({observation:{state:'running',cursor:'live',nativePending:false}});
  for (const enabled of [false,true]) {
    const ws = connectWs(f.url);
    t.after(() => ws.close());
    await ws.waitOpen();
    const accepted = await ws.handshake(appClientFor(f), [BOT_CAP_CORE,BOT_CAP_DSH_DISPATCH,...(enabled?[BOT_CAP_PERSONAL]:[])]);
    assert.equal(accepted.t,'bot/accepted', JSON.stringify(accepted));
    assert.equal(!!accepted.context.personal,enabled);
    const result = await ws.rpc('bot/personal',{...target,hostId:f.hostId,...enqueue(1)});
    assert.equal(result.ok,enabled,JSON.stringify(result));
    if (enabled) {
      assert.equal(result.value.items[0].text,'继续');
      f.ledger.purgeUserRecords(f.scope.botId,f.scope.accountId);
      assert.equal(f.ledger.getDshDispatchSettings(f.scope.botId,f.scope.accountId).enabled,false);
    }
  }
});

test('personal: authorized owner negotiates personal queue by default and explicit false disables it', async t => {
  for (const personalQueue of [undefined, false]) {
    const f = await createTaskServerFixture(t, {personalQueue});
    const ws = connectWs(f.url);
    t.after(() => ws.close());
    await ws.waitOpen();
    const accepted = await ws.handshake(appClientFor(f), [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL]);
    assert.equal(accepted.t, 'bot/accepted', JSON.stringify(accepted));
    assert.equal(accepted.context.personal, personalQueue === false ? undefined : true);
    assert.equal(accepted.context.dshDispatch, true);
  }
});

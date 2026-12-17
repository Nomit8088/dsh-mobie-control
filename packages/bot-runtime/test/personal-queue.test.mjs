import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL } from '@dsh-mobile/protocol';
import { PersonalQueue } from '../lib/personal-queue.js';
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

test('personal: sealed work outlives phone lease only, does not renew a session or bypass revocation', async t => {
  const f = await createTaskServerFixture(t);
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
  const f = await createTaskServerFixture(t);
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

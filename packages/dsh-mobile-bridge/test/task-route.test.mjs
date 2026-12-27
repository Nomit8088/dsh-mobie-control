import assert from 'node:assert/strict';
import { randomBytes, sign, verify } from 'node:crypto';
import test from 'node:test';
import { BOT_DSH_PATH, BOT_TASK_PATH, botTaskProofSigningBytes, botTaskSigningBytes } from '@dsh-mobile/protocol';
import { contextParts, taskHash, TASK_CONTEXT_MAX_PARTS } from '@dsh-mobile/protocol/task-journal';
import { Bridge, TASK_CONTEXT_LIMITS } from '../src/bridge.ts';
import { fixture, issuer, listener, nonce, rpc, send } from './bot-dsh-fixture.mjs';

const methods = ['task/bind','task/submit','task/status'];
async function setup(t, enabled = true, injected = true) {
  const f = await fixture(t,true,enabled);
  const pin = randomBytes(32), origin = 'wss://fixture.ts.net:8877';
  await f.plane.reportBusinessEndpoint({socketUrl:origin+'/mobile/v3',tlsSpkiSha256B64:pin.toString('base64')},origin+BOT_DSH_PATH);
  f.plane.hasCoordinatedTestAuthority = () => true;
  let caps;
  f.plane.control.registerHost = async request => { caps = request.botTaskCapabilities; return {}; };
  await f.plane.registerHost();
  assert.deepEqual(caps,enabled ? ['task/discover',...methods,'task/context/put'] : ['task/discover']);
  const scope = {platformId:issuer,nodeId:f.lease().payload.nodeId,accountId:f.accountId,threadId:'main',botId:'demo',
    spaceId:'space',deviceId:'device',deviceEpoch:1,accountEpoch:f.authEpoch.account,nodeEpoch:f.authEpoch.node,botGrantEpoch:1};
  const {platformId,nodeId,accountId,botId,spaceId} = scope;
  const payload = {scope,target:{grantEpoch:8},text:'  demo\r\n'};
  const command = {platformId,nodeId,accountId,botId,spaceId,hostId:f.hostId,taskId:'task_1',commandId:'cmd_1',
    kind:'message',revision:0,payloadDigest:taskHash(payload)};
  const args = {scope,command,payload};
  const offer = (requestedCaps,actor=scope,patch={}) => {
    const {signature,...base} = f.lease(patch);
    const discover = requestedCaps[0]==='task/discover';
    const unsigned = {...base,purpose:'bot-task-lease',payload:{...base.payload,policyRevision:1,
      tlsSpkiSha256B64:pin.toString('base64url'),tailnetEndpoint:origin+BOT_TASK_PATH,capabilities:discover ? ['task/discover'] : [...methods,'task/context/put'],
      requestedCaps,...(discover ? {purpose:'discover'} : {purpose:'task',taskId:command.taskId}),scopeDigest:taskHash(actor)}};
    return {t:'platform/task-offer',schemaVersion:2,connectionNonce:nonce(),lease:{...unsigned,
      signature:sign(null,botTaskSigningBytes(unsigned),f.gateway.privateKey).toString('base64url')}};
  };
  const calls = [];
  const adapter = { async run(c,p,status,recheck,actor) {
    recheck(); calls.push([c,p,status,actor]);
    return status ? null : {requestId:'fixture',phase:c.kind==='bind'?'bound':'accepted',sessionId:'s'};
  }};
  const bridge = new Bridge({get:()=>undefined},{},{taskWrites:enabled,now:()=>f.plane.time().now},undefined,injected ? adapter : undefined);
  return {f,args,offer,bridge,calls,adapter};
}

test('task discovery excludes ordinary dispatch while only a configured test writer advertises writes', async () => {
  const writer = { runNegotiatedBind() {}, run() {} };
  const inventory = async () => ({ items: [] });
  for (const [config, testWrites, discover, commands, discovery, writes] of [
    [{}, false, undefined, undefined, false, false],
    [{ platformTaskExportsEnabled: true }, false, undefined, undefined, false, false],
    [{ platformTaskDiscoveryEnabled: true }, false, undefined, undefined, true, false],
    [{ platformTaskWritesEnabled: true }, false, undefined, undefined, true, false],
    [{}, true, undefined, undefined, false, false],
    [{}, false, inventory, writer, true, false],
    [{}, true, undefined, writer, false, true],
    [{}, true, inventory, writer, true, true],
  ]) {
    const bridge = new Bridge({ get: () => undefined }, config, { taskWrites: testWrites }, discover, commands);
    assert.equal(bridge.taskDiscoveryEnabled, discovery);
    assert.equal(bridge.taskWritesEnabled, writes);
    assert.equal(bridge.bindRefusalEnabled, writes);
    assert.equal(bridge.taskModeActive, discovery || writes);
    if (discovery || writes) {
      await assert.rejects(bridge.handleBotDshRequest({ authorize: () => assert.fail('ordinary dispatch entered') },
        { method: 'session/list', args: {} }), { code: 'permission/denied' });
    }
  }
});

test('plane rejects task leases by default and requires one supported capability when enabled', async t => {
  for (const enabled of [false,true]) {
    const {f,offer} = await setup(t,enabled);
    for (const caps of [['task/submit'],['task/bind','task/status'],['task/context/put']]) {
      const r = f.plane.createBotDshHandshake(true).offer(offer(caps));
      if (enabled && caps.length===1) assert.equal(r.t,'platform/task-challenge');
      else assert.equal(r.code,'permission/denied');
    }
  }
});

for (const method of methods) test('TLS v2 routes '+method, {timeout:10000}, async t => {
  const {f,args,offer,bridge,calls} = await setup(t);
  const {open} = await listener(t,f,{tasks:true,onRequest:(scope,frame)=>bridge.handleTaskRequest(scope,frame)});
  const socket = await open(BOT_TASK_PATH), request = offer([method]);
  const challenge = await send(socket,request), digest = taskHash(request);
  assert.ok(verify(null,botTaskProofSigningBytes('host-proof',digest,challenge.nonce),f.host.publicKey,Buffer.from(challenge.hostProof,'base64url')));
  const proof = sign(null,botTaskProofSigningBytes('bot-node-proof',digest,challenge.nonce),f.node.privateKey);
  assert.deepEqual(await send(socket,{t:'platform/task-hello',schemaVersion:2,botNodeProof:proof.toString('base64url')}),
    {t:'platform/task-accepted',schemaVersion:2});
  const status = method==='task/status';
  for (const kind of status ? ['bind','message'] : [method==='task/bind'?'bind':'message']) {
    const command = {...args.command,kind};
    const r = await rpc(socket,method,{...args,command});
    assert.equal(r.ok,true,JSON.stringify(r));
    assert.deepEqual(r.value,status ? null : {requestId:'fixture',phase:kind==='bind'?'bound':'accepted',sessionId:'s'});
    assert.deepEqual(calls.pop().slice(0,3),[command,args.payload,status]);
  }
  assert.equal((await rpc(socket,status?'task/submit':'task/status',args)).error.code,'permission/denied');
  assert.equal(calls.length,0);
});

const denied = e => e.code==='permission/denied';
// Capacity refusals are kept apart from authority refusals (V-6).
const busy = e => e.code==='transport/rate-limited';
test('malformed actor, command, lease or args and absent adapter never enter the host', async t => {
  for (const injected of [false,true]) {
    const {args,offer,bridge,calls} = await setup(t,true,injected);
    const {scope,command,payload} = args;
    const check = (input, caps=['task/submit'], actor=scope, method='task/submit') => assert.rejects(bridge.handleTaskRequest({
      taskWrites:true,accountId:scope.accountId,nodeId:scope.nodeId,taskLease:offer(caps,actor).lease,authorize() {},
    },{id:'req',method,args:input}),denied);
    if (!injected) await check(args);
    else {
      for (const input of [null,[],{scope,command},{...args,extra:1},{...args,scope:{...scope,deviceId:'other'}}]) await check(input);
      for (const key of Object.keys(command)) {
        const copy = {...command}; delete copy[key]; await check({...args,command:copy});
      }
      for (const key of ['platformId','accountId','nodeId','botId','spaceId','hostId','taskId']) await check({...args,command:{...command,[key]:'other'}});
      for (const patch of [{commandId:'bad id'},{payloadDigest:'bad'},{revision:-1},{revision:0.2},{kind:'bind'},{kind:'other'},{extra:1}]) {
        await check({scope,payload,command:{...command,...patch}});
      }
      for (const patch of [{threadId:'group:1'},{accountEpoch:0},{nodeEpoch:0},{deviceEpoch:'-1'},{botGrantEpoch:'invalid'},{extra:1}]) {
        const actor = {...scope,...patch}; await check({...args,scope:actor},['task/submit'],actor);
      }
      await check(args,['task/submit','task/status']); await check(args,['task/bind'],scope,'task/bind');
      await check(args,['task/context/put'],scope,'task/context/put');
    }
    assert.deepEqual(calls,[]);
  }
});

test('host receives the original recheck and post-run revocation blocks the receipt', async t => {
  const {args,offer,bridge,adapter} = await setup(t);
  let checks = 0;
  const authorize = () => { if (++checks===3) throw Error('revoked'); };
  adapter.run = async (_c,_p,_status,recheck) => { assert.equal(recheck,authorize); recheck(); return null; };
  await assert.rejects(bridge.handleTaskRequest({...args.scope,taskWrites:true,taskLease:offer(['task/submit']).lease,authorize},
    {id:'req',method:'task/submit',args}),/revoked/);
  assert.equal(checks,3);
});

for (const enabled of [false,true]) for (const injected of [false,true]) {
  test(`final task route checks plane writes=${enabled} and adapter=${injected}`, async t => {
    const {f,args,offer,calls,adapter} = await setup(t,enabled,injected);
    // Deliberately disagree with the plane to catch trust in Bridge options or peer fields.
    let discoveries = 0;
    const bridge = new Bridge({get:()=>undefined},{},{taskWrites:!enabled},async () => {
      discoveries++;
      return {items:[]};
    },injected ? adapter : undefined);
    const {taskWrites} = f.plane.createBotDshHandshake(true);
    assert.equal(taskWrites,enabled);
    const scope = {taskWrites,accountId:args.scope.accountId,nodeId:args.scope.nodeId,authorize() {}};
    for (const method of methods) {
      const taskLease = offer([method]).lease;
      const command = {...args.command,kind:method==='task/bind'?'bind':'message'};
      const frame = {id:'req',method,taskWrites:!enabled,args:{...args,command}};
      const route = bridge.handleTaskRequest({...scope,taskLease},frame);
      if (enabled && injected) {
        assert.equal((await route).ok,true);
        assert.deepEqual(calls.splice(0).map(x=>x.slice(0,3)),[[command,args.payload,method==='task/status']]);
      } else await assert.rejects(route,denied);
      assert.equal(calls.length,0);
    }
    const taskLease = offer(['task/discover']).lease;
    const discovery = await bridge.handleTaskRequest({...scope,taskLease},
      {id:'d',method:'task/discover',args:{scope:args.scope,filter:{},limit:10}});
    assert.equal(discovery.ok,true);
    assert.equal(discoveries,1);
    assert.equal(calls.length,0);
    await assert.rejects(bridge.handleBotDshRequest(scope,{id:'old',method:'session/list',args:{}}),denied);
  });
}

test('command payload must carry the canonical actor and the local write flag must be boolean true', async t => {
  const {args,offer,bridge,calls} = await setup(t);
  for (const method of methods) {
    const scope = {...args.scope,taskWrites:true,taskLease:offer([method]).lease,authorize() {}};
    const request = (payload,local=scope) => {
      const command = {...args.command,kind:method==='task/bind'?'bind':'message',payloadDigest:taskHash(payload)};
      return bridge.handleTaskRequest(local,{id:'req',method,args:{...args,command,payload}});
    };
    for (const taskWrites of [undefined,1,'true']) await assert.rejects(request(args.payload,{...scope,taskWrites}),denied);
    for (const payload of [null,[],1,{}, {scope:null}, {...args.payload,scope:{...args.scope,deviceId:'other'}}]) {
      await assert.rejects(request(payload),denied);
    }
    assert.equal(calls.length,0);
    const reversed = Object.fromEntries(Object.entries(args.scope).reverse());
    assert.equal((await request({...args.payload,scope:reversed})).ok,true);
    assert.equal(calls.splice(0).length,1);
  }
});

// Chunked context: the canonical payload digest is also the manifest digest.
async function chunked(t, size = 200_000) {
  const base = await setup(t);
  const {args,offer} = base;
  const payload = {...args.payload,contextId:'ctx_1',messages:[{messageId:'m',text:'x'.repeat(size)}]};
  const command = {...args.command,payloadDigest:taskHash(payload)};
  const {manifest,parts} = contextParts(command.taskId,payload.contextId,payload);
  assert.ok(parts.length > 2);
  const local = (method, actor=args.scope, patch={}, trustedNow=()=>base.f.plane.time().now) =>
    ({...actor,taskWrites:true,taskLease:offer([method],actor,patch).lease,authorize() {},trustedNow});
  const call = (method, input, actor, patch, trustedNow) => base.bridge.handleTaskRequest(local(method,actor,patch,trustedNow),{id:'req',method,args:input});
  const put = (part, extra={}, actor=args.scope) => call('task/context/put',{scope:actor,command,manifest,part,...extra},actor);
  return {...base,payload,command,manifest,parts,call,put};
}

for (const method of methods) test('context parts then manifest delivers the exact payload via '+method, async t => {
  const c = await chunked(t);
  const command = {...c.command,kind:method==='task/bind'?'bind':'message'};
  const payloadDigest = taskHash(c.payload);
  const {manifest,parts} = contextParts(command.taskId,c.payload.contextId,c.payload);
  for (const [i,part] of parts.entries()) {
    const r = await c.call('task/context/put',{scope:c.args.scope,command,manifest,part});
    assert.deepEqual(r.value,{received:i+1,verified:i===parts.length-1});
  }
  // Re-sending an identical part is accepted without changing the count.
  const again = await c.call('task/context/put',{scope:c.args.scope,command,manifest,part:parts[0]});
  assert.deepEqual(again.value,{received:parts.length,verified:true});
  assert.equal(c.calls.length,0);
  const r = await c.call(method,{scope:c.args.scope,command,manifest});
  assert.equal(r.ok,true);
  assert.deepEqual(c.calls.splice(0).map(x=>x.slice(0,3)),[[command,c.payload,method==='task/status']]);
  assert.equal(taskHash(c.payload),payloadDigest);
  // The buffer is consumed by the read.
  await assert.rejects(c.call(method,{scope:c.args.scope,command,manifest}),denied);
  assert.equal(c.calls.length,0);
});

test('context buffers reject inconsistent, incomplete, foreign, expired and oversized input before run', async t => {
  const c = await chunked(t);
  const {manifest,parts,command,args} = c;
  const submit = (extra={}, actor=args.scope, cmd=command) => c.call('task/submit',{scope:actor,command:cmd,manifest,...extra},actor);
  const fresh = async (fn) => { for (const part of parts) await c.put(part); await fn(); };
  // Manifest and command disagree.
  for (const m of [{...manifest,taskId:'task_2'},{...manifest,digest:'0'.repeat(64)},{...manifest,partCount:0},{...manifest,extra:1}]) {
    await assert.rejects(c.call('task/context/put',{scope:args.scope,command,manifest:m,part:parts[0]}),denied);
  }
  // Tampered or mislabeled parts, then the whole buffer is dropped.
  const bad = [{...parts[1],data:parts[1].data.slice(0,-4)+'AAAA'},{...parts[1],partDigest:'0'.repeat(64)},{...parts[1],partIndex:parts.length},
    {...parts[1],contextId:'other'},{...parts[1],data:parts[0].data,partIndex:1}];
  for (const part of bad) {
    await c.put(parts[0]);
    await assert.rejects(c.put(part),denied);
    await c.put(parts[1]);
    await assert.rejects(submit(),denied);
  }
  // Extra or missing argument keys.
  await assert.rejects(c.put(parts[0],{payload:c.payload}),denied);
  await assert.rejects(c.call('task/context/put',{scope:args.scope,command,part:parts[0]}),denied);
  await assert.rejects(submit({payload:c.payload}),denied);
  // Incomplete buffer is consumed and stays rejected.
  for (const part of parts.slice(0,-1)) await c.put(part);
  await assert.rejects(submit(),denied);
  await c.put(parts.at(-1));
  await assert.rejects(submit(),denied);
  // Another actor or another command cannot read the buffer.
  const other = {...args.scope,deviceId:'device-2'};
  await fresh(async () => {
    await assert.rejects(submit({},other),denied);
    const cmd2 = {...command,commandId:'cmd_2'};
    await assert.rejects(submit({},args.scope,cmd2),denied);
    // The rightful owner still succeeds once.
    assert.equal((await submit()).ok,true);
  });
  assert.equal(c.calls.splice(0).length,1);
  // A same-key request with another digest consumes the buffer. The owner must upload again.
  await fresh(async () => {
    await assert.rejects(submit({},args.scope,{...command,payloadDigest:'f'.repeat(64)}),denied);
    await assert.rejects(submit(),denied);
  });
  // An expired lease cannot open or extend a buffer.
  const now = c.f.plane.time().now;
  await assert.rejects(c.call('task/context/put',{scope:args.scope,command,manifest,part:parts[0]},args.scope,{issuedAt:now-20_000,expiresAt:now-1}),denied);
  // The buffer expires with the last lease even if every part arrived.
  const short = {issuedAt:now-1000,expiresAt:now+150};
  for (const part of parts) await c.call('task/context/put',{scope:args.scope,command,manifest,part},args.scope,short);
  await new Promise(r => setTimeout(r,250));
  await assert.rejects(submit(),denied);
  // Revocation observed by the buffer's own recheck drops everything already received.
  await c.put(parts[0]);
  let checks = 0;
  const revoking = {...args.scope,taskWrites:true,taskLease:c.offer(['task/context/put']).lease,trustedNow:()=>c.f.plane.time().now,authorize() { if (++checks === 2) throw Error('revoked'); }};
  await assert.rejects(c.bridge.handleTaskRequest(revoking,{id:'r',method:'task/context/put',args:{scope:args.scope,command,manifest,part:parts[1]}}),denied);
  assert.equal(checks,2);
  for (const part of parts.slice(1)) await c.put(part);
  await assert.rejects(submit(),denied);
  // A revoked channel cannot touch the buffer at all.
  await fresh(async () => {
    const closed = {...args.scope,taskWrites:true,taskLease:c.offer(['task/submit']).lease,trustedNow:()=>c.f.plane.time().now,authorize() { throw Error('revoked'); }};
    await assert.rejects(c.bridge.handleTaskRequest(closed,{id:'r',method:'task/submit',args:{scope:args.scope,command,manifest}}),/revoked/);
    assert.equal((await submit()).ok,true);
  });
  assert.equal(c.calls.splice(0).length,1);
  assert.equal(c.calls.length,0);
});

test('context buffer quotas are charged per account and node, never per session, device or Bot', async t => {
  const c = await chunked(t,110_000);
  const {args,manifest,parts} = c, L = TASK_CONTEXT_LIMITS;
  assert.deepEqual([L.contexts,L.perAccountNode,L.partBytes,L.maxParts],[8,2,48*1024,TASK_CONTEXT_MAX_PARTS]);
  // V-5: one pair holds two full contexts, a quarter of the global count and bytes. V-6: sizes derive from the protocol cap.
  assert.equal(L.accountNodeBytes,L.perAccountNode*L.maxParts*L.partBytes);
  assert.equal(L.bytes,4*L.accountNodeBytes);assert.equal(L.contexts,4*L.perAccountNode);
  const who = (accountId, extra={}) => ({...args.scope,accountId,...extra});
  // Open one buffer with one valid part. partCount sets the reservation; the part carries the same manifest.
  const start = (actor, id, partCount=manifest.partCount, patch) => {
    const command = {...c.command,accountId:actor.accountId,botId:actor.botId,spaceId:actor.spaceId,commandId:id};
    const m = {...manifest,partCount}, part = {...parts[0],partCount};
    return c.call('task/context/put',{scope:actor,command,manifest:m,part},actor,patch);
  };
  const ok = async (p, label) => assert.equal((await p).ok,true,label);
  const me = who(args.scope.accountId);
  await ok(start(me,'a1'));
  await ok(start(who(me.accountId,{deviceId:'device-2',threadId:'other-thread',botId:'other-bot',spaceId:'space'}),'a2'));
  // A third session, device, thread or Bot of the same account and node gets no extra slot.
  for (const extra of [{deviceId:'device-3'},{threadId:'t3'},{botId:'bot-3'},{deviceEpoch:9},{botGrantEpoch:4}]) {
    await assert.rejects(start(who(me.accountId,extra),'a3'),busy);
  }
  // Other accounts fill the remaining global slots; the ninth buffer is rejected for capacity, not authority.
  for (const [i,acct] of ['acct_b','acct_c','acct_d'].entries()) { await ok(start(who(acct),'b'+i)); await ok(start(who(acct,{deviceId:'x'}),'c'+i)); }
  await assert.rejects(start(who('acct_e'),'e'),busy);
  // A rejected part releases its slot at once, and the freed slot is usable by another account.
  const bad = {...parts[1],data:parts[1].data.slice(0,-4)+'AAAA'};
  await assert.rejects(c.call('task/context/put',{scope:me,command:{...c.command,commandId:'a1'},manifest,part:bad},me),denied);
  await ok(start(who('acct_e'),'e'));
  assert.equal(c.calls.length,0);
});

test('context buffer bytes: a quarter of the global budget per account and node, independent of other subject fields', async t => {
  const c = await chunked(t,110_000);
  const {args,manifest,parts} = c, L = TASK_CONTEXT_LIMITS;
  const who = (accountId, extra={}) => ({...args.scope,accountId,...extra});
  const start = (actor, id, partCount) => {
    const command = {...c.command,accountId:actor.accountId,botId:actor.botId,spaceId:actor.spaceId,commandId:id};
    return c.call('task/context/put',{scope:actor,command,manifest:{...manifest,partCount},part:{...parts[0],partCount}},actor);
  };
  const ok = async (p, label) => assert.equal((await p).ok,true,label);
  const share = L.maxParts, me = args.scope.accountId;
  // A manifest above the protocol part limit is malformed and stays an authority refusal.
  await assert.rejects(start(who(me),'big',share + 1),denied);
  // One pair holds two full contexts. Changing the device, thread or Bot does not open a third.
  await ok(start(who(me),'a1',share));
  await ok(start(who(me,{deviceId:'device-2',threadId:'t2',botId:'b2'}),'a2',share));
  await assert.rejects(start(who(me,{deviceId:'device-3'}),'a3',2),busy);
  // Two pairs no longer fill the Bridge: three more accounts still get their full share.
  for (const acct of ['acct_b','acct_c','acct_d']) { await ok(start(who(acct),acct+'1',share),acct); await ok(start(who(acct,{deviceId:'x'}),acct+'2',share),acct); }
  assert.equal(c.bridge.activeTaskContextCount,8);
  // Four full pairs use the global count and bytes. A fifth pair is refused for capacity, not authority.
  await assert.rejects(start(who('acct_e'),'e1',2),busy);
  assert.equal(c.calls.length,0);
});

test('unfinished buffers of an account and node are reclaimed after their last lease ends', async t => {
  const c = await chunked(t,110_000);
  const {args,manifest,parts} = c;
  const start = (actor, id, patch) => c.call('task/context/put',{scope:actor,command:{...c.command,commandId:id},manifest,part:parts[0]},actor,patch);
  const now = c.f.plane.time().now, short = {issuedAt:now-1000,expiresAt:now+150};
  assert.equal((await start(args.scope,'s1',short)).ok,true);
  assert.equal((await start({...args.scope,deviceId:'device-2'},'s2',short)).ok,true);
  await assert.rejects(start(args.scope,'s3'),busy);
  await new Promise(r => setTimeout(r,250));
  // Both stale, incomplete buffers are reclaimed when the same pair starts a new upload.
  assert.equal((await start(args.scope,'s3')).ok,true);
  assert.equal((await start({...args.scope,deviceId:'device-2'},'s4')).ok,true);
  // A replacement manifest on the same key releases the unfinished buffer immediately.
  await assert.rejects(c.call('task/context/put',{scope:args.scope,command:{...c.command,commandId:'s3'},
    manifest:{...manifest,partCount:manifest.partCount+1},part:{...parts[0],partCount:manifest.partCount+1}},args.scope),denied);
  assert.equal((await start({...args.scope,threadId:'t5'},'s5')).ok,true);
  assert.equal(c.calls.length,0);
});

test('r8 U3: task/status accepts digest-only {scope,command} while task/bind and task/submit reject it', async t => {
  const c = await chunked(t);
  const {args,command} = c;
  // Digest-only status delivers undefined payload + verified actor without opening any context buffer.
  const res = await c.call('task/status',{scope:args.scope,command});
  assert.equal(res.ok,true);
  assert.equal(c.bridge.activeTaskContextCount,0);
  const [gotCmd,gotPayload,gotStatus,gotActor] = c.calls.pop();
  assert.deepEqual(gotCmd,command);
  assert.equal(gotPayload,undefined);
  assert.equal(gotStatus,true);
  assert.deepEqual(gotActor,args.scope);
  // Writes still reject digest-only args.
  await assert.rejects(c.call('task/submit',{scope:args.scope,command}),denied);
  await assert.rejects(c.call('task/bind',{scope:args.scope,command:{...command,kind:'bind'}}),denied);
  assert.equal(c.calls.length,0);
});

test('r8 U4: context buffers use trusted time (immune to local clock skew), auto-expire via timer, and purge immediately on revocation', async t => {
  const c = await chunked(t);
  const {args,command,manifest,parts} = c;
  // 1. Trusted time governs deadlines even when local Date.now() is skewed backwards by 1 hour.
  const realDateNow = Date.now;
  let trustedClock = realDateNow();
  try {
    Date.now = () => trustedClock - 3_600_000;
    const short = {issuedAt:trustedClock-1000,expiresAt:trustedClock+120};
    assert.equal((await c.call('task/context/put',{scope:args.scope,command,manifest,part:parts[0]},args.scope,short,()=>trustedClock)).ok,true);
    assert.equal(c.bridge.activeTaskContextCount,1);
    // Automatic expiry timer purges the buffer without any subsequent put.
    await new Promise(r => setTimeout(r,200));
    assert.equal(c.bridge.activeTaskContextCount,0);
    // Untrusted clock fails closed before opening any buffer.
    const noClock = new Bridge({get:()=>undefined},{},{taskWrites:true},undefined,c.adapter);
    await assert.rejects(noClock.handleTaskRequest({...args.scope,taskWrites:true,taskLease:c.offer(['task/context/put']).lease,authorize(){}},
      {id:'u',method:'task/context/put',args:{scope:args.scope,command,manifest,part:parts[0]}}),denied);
    assert.equal(noClock.activeTaskContextCount,0);
  } finally {
    Date.now = realDateNow;
  }
  // 2. Immediate purge on revocation / policy change (0 ms, not 120 s).
  for (const part of parts) assert.equal((await c.put(part)).ok,true);
  assert.equal(c.bridge.activeTaskContextCount,1);
  // Active matching policy retains the buffer.
  const activePolicy = c.f.plane.authority.effectivePolicy();
  assert.equal(c.bridge.reconcileTaskContexts(activePolicy),0);
  assert.equal(c.bridge.activeTaskContextCount,1);
  // Policy revision change or grant revocation purges immediately.
  assert.equal(c.bridge.reconcileTaskContexts({...activePolicy,botHostGrants:[]}),1);
  assert.equal(c.bridge.activeTaskContextCount,0);
  await assert.rejects(c.call('task/submit',{scope:args.scope,command,manifest}),denied);
  // Also purged when policyRevision advances even if grant still exists.
  assert.equal((await c.put(parts[0])).ok,true);
  assert.equal(c.bridge.activeTaskContextCount,1);
  assert.equal(c.bridge.reconcileTaskContexts({...activePolicy,policyRevision:activePolicy.policyRevision+1}),1);
  assert.equal(c.bridge.activeTaskContextCount,0);
  // P1-2: authority unavailable (durable commit failure) purges buffers even if effectivePolicy() still holds stale data.
  assert.equal((await c.put(parts[0])).ok,true);
  assert.equal(c.bridge.activeTaskContextCount,1);
  assert.equal(c.bridge.reconcileTaskContexts(null),1);
  assert.equal(c.bridge.activeTaskContextCount,0);
  // P2-2: leaseRemainingMs (min of lease.expiresAt and policy.expiresAt) caps buffer lifetime below lease.expiresAt.
  const longLease = {issuedAt:c.f.plane.time().now-1000,expiresAt:c.f.plane.time().now+20_000};
  const cappedScope = {...args.scope,taskWrites:true,taskLease:c.offer(['task/context/put'],args.scope,longLease).lease,
    trustedNow:()=>c.f.plane.time().now,leaseRemainingMs:()=>120,authorize(){}};
  assert.equal((await c.bridge.handleTaskRequest(cappedScope,{id:'cap',method:'task/context/put',args:{scope:args.scope,command,manifest,part:parts[0]}})).ok,true);
  assert.equal(c.bridge.activeTaskContextCount,1);
  await new Promise(r => setTimeout(r,200));
  assert.equal(c.bridge.activeTaskContextCount,0);
});

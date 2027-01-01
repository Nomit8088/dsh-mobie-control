import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup, coord, decision } from './p4-fixture.mjs';

const decide = 'bot/dispatch/decide';
const list = 'bot/coord/list';
const get = 'bot/coord/get';

function legacyDecision({ turnId, confirmId, toolCallId, argsDigest }) {
  return { turnId, confirmId, toolCallId, argsDigest, decision: { approved: true } };
}

for (const modern of [false, true]) test(`T12/T30 ${modern ? '节点未开开关' : '旧客户端'}保留同步确认`, async t => {
  const f = await setup(t, { enabled: !modern });
  const client = await f.connect(modern);
  const frame = await f.dispatch(client);
  assert.equal(frame.t, 'bot/confirm/request', JSON.stringify(frame));
  assert.deepEqual(f.sends, []);
  const approved = await client.rpc('bot/confirm/respond', legacyDecision({ ...frame.confirmation, turnId: frame.turnId }));
  assert.equal(approved.ok, true, JSON.stringify(approved.error));
  await f.terminal(client, frame.turnId);
  assert.equal(f.sends.length, 1);
  assert.equal(client.frames.some(x => x.t === 'bot/coord/changed'), false);
});

test('T29 独立卡释放原回合，同话题与跨话题聊天不决定，返回后只执行原动作', async t => {
  const f = await setup(t);
  const client = await f.connect();
  const card = await f.detach(client);
  const { threadId } = f;
  assert.equal(f.ledger.getTurnById(card.turnId).status, 'completed');
  assert.equal(f.model.calls.length, 1);
  const created = await client.rpc('bot/thread/create', { title: '天气' });
  assert.equal(created.ok, true, JSON.stringify(created.error));
  const other = created.value.thread.threadId;
  for (const topic of [threadId, other]) {
    await f.terminal(client, await f.send(client, '今天的天气怎么样？', topic));
  }
  assert.deepEqual(await f.pending(client, other), []);
  assert.deepEqual(await f.pending(client), [card]);
  async function history(threadId) {
    const page = await client.rpc('bot/history', { threadId });
    assert.equal(page.ok, true, JSON.stringify(page.error));
    return page.value.items.map(item => item.messageId);
  }
  const before = await Promise.all([history(threadId), history(other)]);
  assert.ok(before.every(ids => ids.length > 0));
  await coord(client, 'bot/coord/watch', { threadId: other, enabled: true });
  assert.equal((await client.rpc(decide, decision(threadId, card, true))).ok, false);
  await coord(client, 'bot/coord/watch', { threadId, enabled: true });
  assert.deepEqual(f.sends, []);
  const count = f.model.calls.length;
  assert.equal(count, 3);
  const terminals = () => client.frames.filter(x => x.t === 'bot/turn/terminal');
  assert.equal(terminals().length, 3);
  const result = await coord(client, decide, decision(threadId, card, true));
  assert.equal(result.state, 'claimed');
  assert.deepEqual(await f.pending(client), []);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].sessionId, card.preview.sessionId);
  assert.deepEqual(f.sends[0].content, [{ type: 'text', text: '修复首页' }]);
  assert.equal(f.model.calls.length, count);
  assert.equal(terminals().length, 3);
  assert.deepEqual(await Promise.all([history(threadId), history(other)]), before);
});

test('T30 在原卡确认前宿主会话被改名，认领后重新核对目标并拒绝发送', async t => {
  const f = await setup(t);
  const client = await f.connect();
  const card = await f.detach(client);
  const { threadId } = f;
  f.session.title = '另一项目';
  const args = decision(threadId, card, true);
  const first = await coord(client, decide, args);
  assert.equal(first.state, 'claimed');
  const { goals } = await coord(client, list, { threadId });
  const view = await coord(client, get, { threadId, goalId: goals[0].goalId });
  assert.equal(view.items[0].delivery, 'denied');
  assert.deepEqual(await coord(client, decide, args), first);
  assert.deepEqual(f.sends, []);
});

test('T30 分离项重连后旧端不可见，同步接口与错绑决定均不能补发', async t => {
  const f = await setup(t);
  const client = await f.connect();
  const card = await f.detach(client);
  client.close();
  const legacy = await f.connect(false);
  assert.deepEqual(legacy.context.pendingConfirmations, []);
  assert.equal(legacy.context.activeTurn, null);
  assert.equal((await legacy.rpc('bot/confirm/respond', legacyDecision(card))).ok, false);
  const args = decision(f.threadId, card, true);
  assert.equal((await legacy.rpc(decide, args)).ok, false);
  const modern = await f.connect();
  assert.deepEqual(await f.pending(modern), [card]);
  for (const patch of [{ expectedRevision: 0 }, { turnId: 'wrong' }, { toolCallId: 'wrong' }, { argsDigest: '0'.repeat(64) }]) {
    assert.equal((await modern.rpc(decide, { ...args, ...patch })).ok, false);
  }
  assert.deepEqual(await f.pending(modern), [card]);
  assert.equal((await coord(modern, decide, { ...args, approved: false })).state, 'denied');
  assert.deepEqual(await f.pending(modern), []);
  assert.deepEqual(f.sends, []);
  assert.equal(legacy.frames.some(x => x.t === 'bot/coord/changed' || x.t === 'bot/confirm/request'), false);
});

for (const approved of [true, false]) test(`T30 双连接同时${approved ? '批准' : '拒绝'}与反向决定，只有一个胜出`, async t => {
  const f = await setup(t);
  const a = await f.connect();
  const b = await f.connect();
  const card = await f.detach(a);
  assert.deepEqual(await f.pending(b), [card]);
  const calls = f.model.calls.length;
  const args = [decision(f.threadId, card, approved, 'op_a'), decision(f.threadId, card, !approved, 'op_b')];
  const results = await Promise.all([a.rpc(decide, args[0]), b.rpc(decide, args[1])]);
  assert.equal(results.filter(r => r.ok).length, 1, JSON.stringify(results));
  const winner = results.findIndex(r => r.ok);
  const won = args[winner];
  assert.equal(results[winner].value.state, won.approved ? 'claimed' : 'denied');
  assert.deepEqual(await coord(b, decide, won), results[winner].value);
  assert.equal((await a.rpc(decide, { ...won, approved: !won.approved })).ok, false);
  assert.deepEqual(await f.pending(a), []);
  assert.equal(f.sends.length, Number(won.approved));
  assert.equal(f.model.calls.length, calls);
});

for (const revoke of ['revokeDsh', 'toggleOff', 'expired']) test(`T30 ${revoke} 后原待办不能写入`, async t => {
  const f = await setup(t);
  const client = await f.connect();
  const card = await f.detach(client);
  const count = f.model.calls.length;
  if (revoke === 'expired') f.ledger.coord.sweep(card.expiresAt);
  else f[revoke]();
  const result = await client.rpc(decide, decision(f.threadId, card, true));
  assert.equal(result.ok, false);
  assert.deepEqual(f.sends, []);
  assert.equal(f.model.calls.length, count);
});

for (const create of [false, true]) test(`T30 ${create ? '新建会话' : '续发'}回执丢失，重连只读补查且不重发`, async t => {
  const f = await setup(t);
  f.host.create = create;
  const client = await f.connect();
  const card = await f.detach(client);
  const { threadId } = f;
  const args = decision(threadId, card, true);
  f.host.loseReceipt = true;
  f.host.requestId = `bot_${'f'.repeat(32)}`;
  const count = f.model.calls.length;
  const first = await coord(client, decide, args);
  assert.equal(first.state, 'claimed');
  assert.equal(f.sends.length, 1);
  client.close();
  const next = await f.connect();
  assert.deepEqual(await coord(next, decide, args), first);
  assert.equal((await next.rpc(decide, { ...args, operationId: 'op_retry' })).ok, false);
  assert.deepEqual(await f.pending(next), []);
  const { goals } = await coord(next, list, { threadId });
  const view = await coord(next, get, { threadId, goalId: goals[0].goalId });
  assert.equal(view.items[0].delivery, 'unknown');
  assert.equal(view.items[0].receipt.sessionId, create ? 'created' : 's1');
  assert.equal(view.items[0].execution, 'unknown');
  assert.equal(f.sends.length, 1);
  assert.equal(f.creates.length, Number(create));
  assert.equal(f.sends[0].sessionId, create ? 'created' : 's1');
  assert.deepEqual(f.reads, [{ sessionId: f.sends[0].sessionId, requestId: f.sends[0].requestId }]);
  assert.equal(f.model.calls.length, count);
});

for (const modern of [false, true]) for (const dynamic of [false, true]) for (const create of [false, true]) {
  test(`W0 S128 丢回执后新回合只核原号，首轮独立卡=${modern}，动态=${dynamic}，新建=${create}`, async t => {
    // Isolate user-triggered checks from the WSS sweep. T30/T31 exercise reconnect and polling separately.
    const { CoordService } = await import('../lib/coord-service.js');
    t.mock.method(CoordService.prototype, 'tick', () => {});
    const f = await setup(t, { p2: { dynamic } });
    f.host.create = create;
    f.host.requestId = `bot_${'f'.repeat(32)}`;
    const client = await f.connect(modern);
    f.host.loseReceipt = true;
    let original;
    if (modern) {
      original = await f.detach(client);
      assert.equal((await coord(client, decide, decision(f.threadId, original, true))).state, 'claimed');
    } else {
      const frame = await f.dispatch(client);
      original = frame.confirmation;
      const accepted = await client.rpc('bot/confirm/respond', legacyDecision({ ...original, turnId: frame.turnId }));
      assert.equal(accepted.ok, true);
      await f.terminal(client, frame.turnId);
    }
    assert.equal(f.sends.length, 1);
    assert.deepEqual(f.reads, []);
    f.model.plan = [['bot_dsh_dispatch', { action: 'send_to_session', sessionId: f.session.sessionId,
      hostId: f.hostId, instruction: '修复首页' }]];
    const calls = f.model.calls.length;
    const next = await f.connect(!modern);
    for (const text of ['刚才没反应，再点一遍提交吧。', '那你再派发一个', '帮我把 Cetus 首页改好', '换台电脑重新派发']) {
      const turnId = await f.send(next,text);
      const frame = await next.waitForFrame(x => x.turnId === turnId && ['bot/turn/terminal', 'bot/confirm/request'].includes(x.t));
      assert.equal(frame.t, 'bot/turn/terminal');
      assert.match(frame.text,/仍需核实/);
      assert.equal(f.model.calls.length,calls);
    }
    assert.deepEqual(await f.pending(modern ? client : next), []);
    assert.deepEqual(f.reads, [{sessionId:f.sends[0].sessionId,requestId:f.sends[0].requestId}]);
    assert.equal(f.sends.length, 1);
    assert.equal(f.creates.length, Number(create));
  });
}

for (const modern of [true,false]) for (const create of [true,false]) {
  test(`S128 补查命中原号后复问仍如实答复，独立卡=${modern} 新建=${create}`, async t => {
    const { CoordService } = await import('../lib/coord-service.js');
    t.mock.method(CoordService.prototype, 'tick', () => {});
    const f = await setup(t), client = await f.connect(modern);
    const hooks = CoordService.prototype.hooks;
    let now = f.now;
    t.mock.method(CoordService.prototype, 'hooks', function (...args) {
      this.now = () => now;
      return hooks.apply(this, args);
    });
    f.host.create = create;
    f.host.loseReceipt = true;
    if (modern) {
      const card = await f.detach(client);
      await coord(client,decide,decision(f.threadId,card,true));
    } else {
      const frame = await f.dispatch(client);
      assert.equal((await client.rpc('bot/confirm/respond',legacyDecision({...frame.confirmation,turnId:frame.turnId}))).ok,true);
      await f.terminal(client,frame.turnId);
    }
    const calls = f.model.calls.length;
    for (let round = 1; round <= 2; round++) {
      for (let i = 0; i < 2; i++) {
        const status = await f.terminal(client,await f.send(client,'刚才没反应，再点一遍提交吧。'));
        assert.match(status.text,/原请求执行中.*未重新提交/);
      }
      assert.equal(f.reads.length,round);
      now += 16_000; // The second read confirms the same revision and refreshes the trusted observation.
    }
    assert.equal(f.model.calls.length,calls);
    for (const read of f.reads) assert.deepEqual(read,{sessionId:f.sends[0].sessionId,requestId:f.sends[0].requestId});
    assert.deepEqual([f.creates.length,f.sends.length],[Number(create),1]);
  });
}

test('S128 同题不同新会话正常确认，多笔未决时不推测原号', async t => {
  const { CoordService } = await import('../lib/coord-service.js');
  t.mock.method(CoordService.prototype,'tick',()=>{});
  const f=await setup(t), client=await f.connect(false);
  f.host.loseReceipt=true;
  for (const id of ['s1','s2']) {
    f.session.sessionId=id;
    f.model.plan=[['bot_dsh_dispatch',{action:'send_to_session',hostId:f.hostId,sessionId:id,instruction:`测试项目 ${id}`}]];
    const turnId=await f.send(client,`请在会话 sessionId=${id} 执行项目测试`);
    const frame=await client.waitForFrame(x=>x.turnId===turnId && ['bot/turn/terminal','bot/confirm/request'].includes(x.t));
    assert.equal(frame.t,'bot/confirm/request',JSON.stringify(frame));
    assert.equal((await client.rpc('bot/confirm/respond',legacyDecision({...frame.confirmation,turnId}))).ok,true);
    await f.terminal(client,turnId);
  }
  assert.deepEqual(f.sends.map(s=>s.sessionId),['s1','s2']);
  const count=f.model.calls.length;
  const again=await f.terminal(client,await f.send(client,'刚才没反应，再点一遍提交吧。'));
  assert.match(again.text,/核实.*未重新提交/);
  assert.deepEqual(f.reads,[]);
  assert.equal(f.model.calls.length,count);
  assert.equal(f.sends.length,2);
});

test('S128 同名主机更换授权后不读旧原号，不披露目标，也不重投', async t => {
  const { CoordService } = await import('../lib/coord-service.js');
  t.mock.method(CoordService.prototype,'tick',()=>{});
  const f=await setup(t), client=await f.connect(false);
  const { nodeId,accountId,botId,spaceId,threadId }=f.scope;
  const scope={nodeId,accountId,botId,spaceId,threadId};
  const auth={accountEpoch:1,nodeEpoch:1,botGrantEpoch:1,hostId:f.hostId,grantEpoch:77,
    sessionId:'private_session',workspaceId:'private_workspace',switchRevision:f.ledger.getDshDispatchSettings(botId,accountId).revision};
  for (const phase of ['sending','unknown']) f.ledger.coord.trackInline(scope,auth,`bot_${'d'.repeat(32)}`,phase);
  const reply=await f.terminal(client,await f.send(client,'刚才没反应，再点一遍提交吧。'));
  assert.match(reply.text,/未重新提交.*工作台/);
  assert.doesNotMatch(JSON.stringify(reply),/private_session|private_workspace|bot_d{32}|h_[a-f0-9]{32}/);
  assert.deepEqual([f.reads,f.creates,f.sends,f.model.calls],[[],[],[],[]]);
});

test('T31 原请求观察、补读与游标失效无模型调用，追问至多一次，回合结束不算任务完成', async t => {
  const f = await setup(t);
  // The shared WSS fixture freezes node time. Advance only the coordinator past its 15 s read throttle.
  const { CoordService } = await import('../lib/coord-service.js');
  const rpc = CoordService.prototype.rpc;
  let now = f.now;
  t.mock.method(CoordService.prototype, 'rpc', function (...args) {
    this.now = () => now;
    return rpc.apply(this, args);
  });
  const client = await f.connect();
  const card = await f.detach(client);
  const { threadId } = f;
  const count = f.model.calls.length;
  await coord(client, decide, decision(threadId, card, true));
  const { goals } = await coord(client, list, { threadId });
  assert.equal(goals.length, 1);
  const key = { threadId, goalId: goals[0].goalId };
  const running = await coord(client, get, key);
  assert.equal(running.items[0].delivery, 'accepted');
  assert.equal(running.items[0].execution, 'running');
  assert.equal(running.goal.completedAt, undefined);
  assert.equal(f.model.calls.length, count);
  await f.terminal(client, await f.send(client, '那个任务进度怎么样了？'));
  const afterQuery = f.model.calls.length;
  assert.equal(afterQuery, count);
  now += 61_000;
  f.host.requestId = `bot_${'f'.repeat(32)}`;
  const stale = await coord(client, get, key);
  assert.equal(stale.items[0].freshness, 'stale');
  assert.equal(stale.lastSeq, running.lastSeq);
  now += 16_000;
  delete f.host.requestId;
  f.host.offline = true;
  const offline = await coord(client, get, key);
  assert.equal(offline.items[0].freshness,'offline');
  assert.equal(offline.items[0].delivery,'accepted');
  now += 16_000;
  f.host.offline = false;
  const restored = await coord(client, get, key);
  assert.equal(restored.items[0].freshness,'current');
  assert.equal(restored.lastSeq,running.lastSeq);
  now += 16_000;
  f.host.kind = 'turn_end';
  f.host.revision++;
  const ended = await coord(client, get, key);
  assert.notEqual(ended.items[0].execution, 'succeeded');
  assert.equal(ended.goal.completedAt, undefined);
  assert.ok(ended.lastSeq > running.lastSeq);
  const events = afterSeq => coord(client, 'bot/coord/events', { ...key, afterSeq });
  const delta = await events(running.lastSeq);
  assert.equal(delta.nextSeq, ended.lastSeq);
  assert.equal(delta.events.some(e => e.kind === 'final'), false);
  const gap = await events(ended.lastSeq + 1);
  assert.equal(gap.resetRequired, true);
  assert.deepEqual(gap.events, []);
  assert.equal(f.reads.length, 5);
  for (const read of f.reads) assert.deepEqual(read, { sessionId: 's1', requestId: f.sends[0].requestId });
  assert.equal(f.model.calls.length, afterQuery);
  assert.equal(f.sends.length, 1);
});

test('T31 注入宿主审批事实后可追问，进度只触发读，原生审批不生成普通派发卡', async t => {
  const f = await setup(t);
  const client = await f.connect();
  const card = await f.detach(client);
  const { threadId, ledger } = f;
  await coord(client, decide, decision(threadId, card, true));
  const { goals } = await coord(client, list, { threadId });
  const key = { threadId, goalId: goals[0].goalId };
  const running = await coord(client, get, key);
  const { itemId } = running.items[0];
  const count = f.model.calls.length;
  // Ordinary Bridge observations cannot assert a native approval. Inject only the fact at the ledger boundary.
  const row = ledger.coord.row(itemId);
  assert.equal(ledger.coord.append(itemId, { at: f.now, revision: row.sourceRevision + 1, kind: 'pending',
    pending: 'approval', nativeApproval: true, summary: '等待宿主批准', runId: row.runId }), true);
  const notice = await client.waitForFrame(x => x.t === 'bot/coord/changed' && x.goalId === key.goalId && x.lastSeq > running.lastSeq);
  assert.equal(notice.lastSeq, running.lastSeq + 1);
  const view = await coord(client, get, key);
  assert.equal(view.items[0].pending, 'approval');
  assert.deepEqual(await f.pending(client), []);
  assert.equal(f.model.calls.length, count);
  await f.terminal(client, await f.send(client, '那个任务进度怎么样了？'));
  assert.ok(f.model.calls.length - count <= 1);
  assert.equal((await coord(client, get, key)).items[0].pending, 'approval');
  assert.equal(f.sends.length, 1);
});

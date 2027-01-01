import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { discover } from './cet090-fixture.mjs';
import { caps, end, loop, rpc } from './cet090-trace-loop.mjs';
import { toolOutputs } from './p2-engine-fixture.mjs';

const method = 'bot/private/toolTrace';
const coords = (peer, turnId, threadId = peer.threadId) => ({ schemaVersion: 1, threadId, turnId });
const unavailable = { schemaVersion: 1, state: 'unavailable' };
const find = [[discover, { query: '工作查证' }]];
const read = [[p.BOT_WORK_READ, { need: 'status', hint: '月结' }]];
const history = (peer, threadId = peer.threadId) => rpc(peer, 'bot/history', { threadId });
const records = (peer, threadId = peer.threadId) => rpc(peer, 'bot/private/records', { schemaVersion: 1, threadId, filter: 'all' });
const operations = (page, id) => page.operations.filter(op => op.source.turnId === id);
const progress = (peer, id) => peer.frames.filter(x => x.t === 'bot/tool/progress' && x.turnId === id);
const noDetails = value => assert.doesNotMatch(JSON.stringify(value), /bot_discover_capabilities|"(?:discoveries|businessCalls|toolTrace|modelRequests)"/);

test('H17 已有主机目录和历史检索仍走原授权，普通工作追问回到只读目录', async t => {
  const f = await loop(t), peer = await f.open();
  for (const [text, tool] of [['列出我的电脑', 'bot_dsh_read'], ['本地有几个工作区？', 'bot_dsh_read'],
    ['列出我的会话', 'bot_dsh_read'], ['搜索本题历史消息', 'bot_history_search']]) {
    const { calls } = await f.turn(peer, [], text);
    assert.ok(calls[0].tools.includes(tool), JSON.stringify([text, calls[0].tools]));
    assert.ok(!calls[0].tools.includes('bot_dsh_dispatch'));
  }
  for (const text of ['那个工作区的任务做完了吗？', '查 group/alpha 的项目记录']) {
    const { calls } = await f.turn(peer, [], text);
    assert.ok(calls[0].tools.includes(discover) && !calls[0].tools.includes('bot_dsh_read'));
  }
  f.insert('核对月结');
  const result = await f.turn(peer, [read]);
  assert.match(result.terminal.text, /核对月结/);
  assert.equal(f.reads.length, 1);
});

for (const [name, settings, work, trace, follow] of [
  ['旧 Bot 名单不再分流', { readToolTrial: { enabled: true, botIds: ['unused'], adapters: ['chat'], toolModels: ['mock/p7-engine'] } }, true, true, true],
  ['接口受限', { readToolTrial: { adapters: ['responses'] } }, false, true, false],
  ['模型能力受限', { models: [{ id: 'mock/p7-engine', supportsTools: false }] }, false, true, false],
  ['显式空模型能力', { readToolTrial: { toolModels: [] } }, false, true, false],
  ['预算只够一步', { defaultMaxSteps: 1 }, false, true, false],
  ['协调视图已关闭', { dshDispatch: { coordView: false } }, false, true, false],
  ['拒绝任务推送', { dshDispatch: { taskPush: false } }, true, true, false],
  ['关闭跟进与详情', { readToolTrial: { workFollow: false }, privateChat: { toolTrace: false } }, true, false, false],
  ['原记录拒绝', { privateChat: { records: false } }, true, false, true],
  ['全局停用优先', { readToolTrial: { enabled: false, workFollow: true }, privateChat: { toolTrace: true } }, false, false, false],
]) test(`H17/H18 新签名连接按原授权与能力协商 · ${name}`, async t => {
  const f = await loop(t, { settings });
  const offer = [...caps, p.BOT_CAP_TASK_PUSH, p.BOT_CAP_WORK_ENTRY];
  for (const index of [0, 2]) {
    const peer = await f.open(index, offer, work);
    assert.equal(p.acceptsBotToolTrace(offer, peer.context), trace);
    assert.equal(peer.context.negotiatedCaps.includes(p.BOT_CAP_WORK_ENTRY), work);
    assert.equal(work && !!peer.context.taskPush && f.admission.workFollowEnabled(peer.context.botId), follow);
    const query = { schemaVersion: 1, requestId: randomUUID(), threadId: peer.threadId, timeZone: 'UTC', query: { need: 'status' } };
    const result = await peer.rpc('bot/work/lookup', query);
    assert.equal(result.ok, work);
    if (!work) assert.equal(result.error.code, 'capability/unavailable');
    else {
      const turn = await f.turn(peer, [read]);
      assert.ok(turn.calls[0].tools.includes(p.BOT_WORK_READ));
    }
    peer.close();
  }
  assert.equal(f.reads.length, work ? 2 : 0);
  assert.deepEqual(f.legacyReads, []);
});

test('H18 签名回合出模型请求后整体停用，迟到工具不得读，恢复后只处理新请求', async t => {
  const f = await loop(t), peer = await f.open();
  f.insert('核对月结');
  const stream = f.model.doStream;
  f.model.doStream = async options => {
    const result = await stream(options);
    f.config.readToolTrial = { enabled: false };
    return result;
  };
  f.model.steps = [read];
  const { turnId } = await rpc(peer, 'bot/turn/send', { requestId: randomUUID(), threadId: peer.threadId,
    text: '月结弄好了没？', workContext: { timeZone: 'UTC' } });
  const stopped = await peer.waitForFrame(frame => frame.t === 'bot/turn/terminal' && frame.turnId === turnId, 15000);
  assert.equal(stopped.status, 'failed');
  assert.equal(stopped.error.code, 'permission/denied');
  assert.equal(f.model.calls.length, 1);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.legacyReads, []);
  assert.doesNotMatch(JSON.stringify(peer.frames), /核对月结/);
  delete f.config.readToolTrial;
  f.model.doStream = stream;
  const fresh = await f.turn(await f.open(1), [read]);
  assert.match(fresh.terminal.text, /核对月结/);
  assert.deepEqual(f.reads.map(r => r.requestId), [fresh.requestId]);
});

async function detail(peer, turnId, threadId = peer.threadId) {
  const value = await rpc(peer, method, coords(peer, turnId, threadId));
  assert.ok(p.isBotToolTraceResult(value));
  return value;
}

async function replay(peer, turnId) {
  const result = await rpc(peer, 'bot/turn/subscribe', { turnId, threadId: peer.threadId, afterSeq: 0 });
  assert.equal(result.turnId, turnId);
  assert.ok(result.replayed > 0 && !result.gap);
  return end(peer, turnId);
}

test('H15 签名私聊只展示定义、只发现、发现再查、直接查，展开和重连不再调用', async t => {
  const f = await loop(t), peer = await f.open();
  assert.ok(p.acceptsBotToolTrace(caps, peer.context));
  assert.equal(peer.context.toolTrace, true);
  f.insert('核对月结');
  const results = [];
  for (const [steps, discoveries, calls] of [[[], 0, 0], [[find], 1, 0], [[find, read], 1, 1], [[read], 0, 1]]) {
    const before = peer.frames.length;
    const turn = await f.turn(peer, steps);
    const { turnId, requestId, terminal } = turn;
    assert.ok(turn.calls[0].tools.includes(discover) && turn.calls[0].tools.includes(p.BOT_WORK_READ));
    assert.equal(turn.calls.length, 1 + steps.length);
    assert.equal(f.reads.filter(r => r.requestId === requestId).length, calls);
    if (discoveries) assert.equal(toolOutputs(turn.calls[1].prompt)[0].matches[0].label, '工作查证');
    if (calls) assert.match(terminal.text, /核对月结.*本轮已结束/);
    const ops = operations(await records(peer), turnId);
    assert.equal(ops.length, calls);
    const phases = progress(peer, turnId);
    assert.deepEqual(phases.map(x => x.phase), calls ? ['started', 'completed'] : []);
    if (calls) {
      assert.equal(ops[0].total, 1);
      assert.deepEqual(ops[0].steps.map(s => [s.label, s.state]), [['工作查询', 'succeeded']]);
      assert.ok(phases.every(x => x.toolCallId === ops[0].steps[0].toolCallId));
    }
    const messages = (await history(peer)).items;
    assert.ok(messages.some(m => m.role === 'assistant' && m.text === terminal.text));
    noDetails(peer.frames.slice(before));
    const counts = [f.model.calls.length, f.reads.length, f.notices.length];
    const trace = await detail(peer, turnId);
    assert.equal(trace.state, 'available');
    assert.deepEqual([trace.modelRequests, trace.discoveries, trace.businessCalls], [turn.calls.length, discoveries, calls]);
    assert.equal(trace.truncated, false);
    assert.deepEqual(trace.events.filter(e => ['read', 'write'].includes(e.kind)).map(e => [e.kind, e.status, e.label]),
      calls ? [['read', 'ok', '工作查询']] : []);
    assert.deepEqual(await detail(peer, turnId), trace);
    assert.deepEqual(operations(await records(peer), turnId), ops);
    assert.deepEqual([f.model.calls.length, f.reads.length, f.notices.length], counts);
    results.push({ turnId, requestId, ops, phases });
  }
  assert.equal(f.reads.length, 2);
  assert.equal(f.model.calls.length, 8);
  assert.deepEqual(f.diagnostics.map(d => d.routing.businessCalls), [0, 0, 1, 1]);
  peer.close();
  const fresh = await f.open();
  const page = await records(fresh);
  assert.equal(page.operations.length, 2);
  assert.equal((await history(fresh)).items.filter(m => m.role === 'assistant').length, 4);
  for (const { turnId, requestId, ops, phases } of results) {
    assert.deepEqual(operations(page, turnId), ops);
    assert.deepEqual(await rpc(fresh, 'bot/turn/status', { threadId: fresh.threadId, requestId }),
      { turnId, requestId, status: 'completed' });
    await replay(fresh, turnId);
    assert.deepEqual(progress(fresh, turnId), phases);
    assert.deepEqual(await detail(fresh, turnId), unavailable);
  }
  noDetails(fresh.frames.filter(frame => frame.t !== 'bot/accepted'));
  assert.deepEqual([f.model.calls.length, f.reads.length], [8, 2]);
  assert.deepEqual(f.legacyReads, []);
});

test('H16 当前题记录可恢复，跨题临时结果、其他 Bot 和其他账号的标记均受原来源限制', async t => {
  const f = await loop(t), peer = await f.open(), second = await f.open(1), neighbor = await f.open(2), other = await f.open(3);
  assert.notEqual(peer.context.deviceId, second.context.deviceId);
  assert.notEqual(peer.context.registrationId, second.context.registrationId);
  assert.equal(peer.context.accountId, neighbor.context.accountId);
  assert.notEqual(peer.context.botId, neighbor.context.botId);
  assert.notEqual(peer.context.accountId, other.context.accountId);
  const topic = f.topic(), title = '临时汇总XTOPICZ', argument = 'XARGZ';
  const { botId, accountId, threadId } = peer.context;
  f.insert('核对月结XCURRENTZ');
  f.insert(title, topic, f.owners[0], '原题受限正文XBODYZ');
  // Positive controls use each source's own authorized connection without a model round trip.
  for (const [client, owner, marker] of [[neighbor, f.owners[1], 'XBOTZ'], [other, f.owners[2], 'XACCOUNTZ']]) {
    f.insert(marker, client.threadId, owner);
    const own = await rpc(client, 'bot/work/lookup', { schemaVersion: 1, threadId: client.threadId,
      requestId: randomUUID(), timeZone: 'UTC', query: { need: 'status' } });
    assert.ok(own.items.some(row => row.label.includes(marker)));
  }
  const local = await f.turn(peer, [[[discover, { query: argument }]], read]);
  assert.match(JSON.stringify(local.calls), /XARGZ/);
  assert.match(local.terminal.text, /XCURRENTZ/);
  const localTrace = await detail(peer, local.turnId);
  assert.equal(localTrace.businessCalls, 1);
  const temporary = await f.turn(peer, [[[p.BOT_WORK_READ, { need: 'status', scope: 'visible', hint: '临时汇总' }]]], '其他聊天的进展呢？');
  const view = peer.frames.find(x => x.t === 'bot/work/view' && x.requestId === temporary.requestId);
  assert.ok(view.items.some(item => item.label.includes(title)));
  const source = f.ledger.coord.events({ nodeId: peer.context.nodeId, botId, accountId, threadId: topic, spaceId: '', visible: () => true },
    { threadId: topic, goalId: view.items[0].entryRef, afterSeq: 0 }, Date.now());
  assert.ok(source.events.some(event => event.summary.includes('XBODYZ')));
  assert.deepEqual(toolOutputs(temporary.calls.at(-1).prompt), [{ outcome: 'shown_in_app' }]);
  const tempTrace = await detail(peer, temporary.turnId);
  assert.equal(tempTrace.businessCalls, 1);
  assert.deepEqual(progress(peer, temporary.turnId), []);
  const page = await records(peer);
  assert.deepEqual(operations(page, temporary.turnId), []);
  assert.equal(operations(page, local.turnId)[0].total, 1);
  await history(peer, topic);
  assert.ok(peer.frames.some(x => x.t === 'bot/work/view' && x.phase === 'clear' && x.requestId === temporary.requestId));
  assert.deepEqual(await detail(peer, local.turnId, topic), unavailable);
  assert.deepEqual(await detail(peer, local.turnId), unavailable);
  await history(peer);
  assert.deepEqual(await detail(peer, local.turnId), localTrace);
  for (const client of [neighbor, other]) {
    await history(client);
    assert.deepEqual(await detail(client, local.turnId), unavailable);
    assert.deepEqual(await detail(client, local.turnId, threadId), unavailable);
    assert.equal((await client.rpc('bot/turn/subscribe', { threadId: client.threadId, turnId: local.turnId, afterSeq: 0 })).ok, false);
  }
  peer.close();
  const fresh = await f.open();
  for (const client of [second, fresh]) {
    assert.deepEqual((await records(client)).operations, page.operations);
    const messages = (await history(client)).items;
    assert.equal(messages.length, 2);
    assert.match(messages.find(m => m.role === 'assistant').text, /重新核对原记录/);
    for (const { turnId } of [local, temporary]) {
      await replay(client, turnId);
      assert.deepEqual(await detail(client, turnId), unavailable);
    }
    assert.deepEqual(progress(client, local.turnId), progress(peer, local.turnId));
    assert.deepEqual(client.frames.filter(x => x.t === 'bot/work/view'), []);
    noDetails(client.frames.filter(x => x.t !== 'bot/accepted'));
  }
  const follow = await f.turn(fresh, [], '你好');
  assert.ok(follow.calls.length > 0);
  const { ledger } = f;
  const audit = ledger.listAudit();
  assert.ok(audit.some(e => e.event === 'turn.completed' && e.subject === temporary.turnId));
  const stored = [ledger.threads.getThread(botId, accountId, threadId), ledger.threads.getSummary(botId, accountId, threadId),
    ledger.memories.list({ scope: 'account', accountId }), ledger.memories.list({ scope: 'bot', accountId, botId })];
  for (const query of ['XTOPICZ', 'XBODYZ', 'XBOTZ', 'XACCOUNTZ', argument]) {
    assert.deepEqual(ledger.threads.searchHistory({ botId, accountId, threadId, query }), []);
  }
  const ordinary = peer.frames.filter(frame => frame.t !== 'bot/work/view');
  const evidence = [localTrace, tempTrace, audit, f.notices, f.diagnostics, stored, second.frames, fresh.frames, follow.calls];
  assert.doesNotMatch(JSON.stringify(evidence), /XCURRENTZ|XARGZ/);
  assert.doesNotMatch(JSON.stringify([ordinary, view]), /XBODYZ|XBOTZ|XACCOUNTZ|XARGZ/);
  const forbidden = JSON.stringify([ordinary, evidence, f.model.calls]);
  for (const marker of ['XTOPICZ', 'XBODYZ', 'XBOTZ', 'XACCOUNTZ', view.viewRef, view.items[0].entryRef]) {
    assert.ok(marker && !forbidden.includes(marker), 'restricted view escaped its source');
  }
  assert.equal(f.reads.length, 2);
});

test('H17 未提议工作查证和详情的旧 App 使用原授权的主机查询', async t => {
  const f = await loop(t);
  const peer = await f.open(0, [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_PRIVATE_RECORDS]);
  assert.ok(!Object.hasOwn(peer.context, 'workLookup') && !Object.hasOwn(peer.context, 'toolTrace'));
  const { turnId, calls } = await f.turn(peer, [[['bot_dsh_read', { action: 'list_hosts' }]]], '查询 DSH 主机');
  assert.ok(calls[0].tools.includes('bot_dsh_read') && !calls[0].tools.includes(p.BOT_WORK_READ));
  assert.deepEqual(f.legacyReads, ['list_hosts']);
  assert.deepEqual(f.reads, []);
  assert.ok(!Object.hasOwn(peer.requests[0].args, 'workContext'));
  assert.equal(operations(await records(peer), turnId)[0].total, 1);
  noDetails([peer.frames, peer.requests]);
  assert.equal((await peer.rpc(method, coords(peer, turnId))).error?.code, 'capability/unavailable');
  assert.equal(f.legacyReads.length, 1);
});

test('H17 旧端、缺依赖、账号名单与仅回显能力名都不能启用详情，原查询仍可用', async t => {
  const f = await loop(t), chat = f.config.privateChat;
  // Emulate a node which authenticates normally but only echoes the new name in negotiatedCaps.
  const create = f.admission.createHandshakeSession.bind(f.admission);
  let echo = false;
  f.admission.createHandshakeSession = (...args) => {
    const handshake = create(...args), hello = handshake.handleHello.bind(handshake);
    handshake.handleHello = frame => {
      const step = hello(frame);
      if (echo && step.state === 'accepted') delete step.frame.context.toolTrace;
      return step;
    };
    return handshake;
  };
  for (const mode of ['old-app', 'no-records', 'old-node', 'allowlist', 'echo']) {
    echo = mode === 'echo';
    chat.toolTrace = mode !== 'old-node';
    chat.accountIds = mode === 'allowlist' ? [f.owners[2].accountId] : [f.owners[0].accountId];
    const offer = caps.filter(cap => !(mode === 'old-app' && cap === p.BOT_CAP_TOOL_TRACE)
      && !(mode === 'no-records' && cap === p.BOT_CAP_PRIVATE_RECORDS));
    const peer = await f.open(0, offer);
    assert.equal(peer.context.negotiatedCaps.includes(p.BOT_CAP_TOOL_TRACE), echo, mode);
    assert.equal(peer.context.privateRecords, ['no-records', 'allowlist'].includes(mode) ? undefined : true, mode);
    assert.ok(!Object.hasOwn(peer.context, 'toolTrace'));
    assert.equal(p.acceptsBotToolTrace(offer, peer.context), false, mode);
    if (mode === 'old-app') f.insert('核对月结');
    const { turnId, terminal } = await f.turn(peer, [read]);
    assert.match(terminal.text, /核对月结.*本轮已结束/);
    assert.equal(f.captures.has(turnId), false, mode);
    assert.equal(peer.requests.some(r => r.method === method), false);
    noDetails([peer.requests, peer.frames]);
    // Explicit unsupported request exercises the server independently of App-side gating.
    const rejected = await peer.rpc(method, coords(peer, turnId));
    assert.equal(rejected.error?.code, 'capability/unavailable', mode);
    if (peer.context.privateRecords) assert.equal(operations(await records(peer), turnId)[0].total, 1);
    assert.ok((await history(peer)).items.some(m => m.text === terminal.text));
    peer.close();
  }
  assert.equal(f.reads.length, 5);
  assert.equal(f.model.calls.length, 10);
  assert.deepEqual(f.legacyReads, []);
});

test('H17 单调用模型逐步发现和读取，关闭详情后原话题的记录及查证仍有效', async t => {
  const f = await loop(t, { singleCall: true }), peer = await f.open();
  f.insert('核对月结');
  const gate = Promise.withResolvers(), stream = f.model.doStream.bind(f.model);
  f.model.doStream = async options => { await gate.promise; return stream(options); };
  const afterDiscovery = (_tools, outputs) => outputs.at(-1)?.matches?.[0]?.label === '工作查证' ? read : [];
  const pending = f.turn(peer, [find, afterDiscovery]);
  try {
    const started = await Promise.race([peer.waitForFrame(frame => frame.t === 'bot/turn/started'), pending]);
    assert.deepEqual(await detail(peer, started.turnId), unavailable);
  } finally { gate.resolve(); }
  const { turnId, calls, terminal } = await pending;
  assert.deepEqual(calls.map(call => toolOutputs(call.prompt).length), [0, 1, 2]);
  assert.match(terminal.text, /核对月结/);
  const before = await detail(peer, turnId);
  assert.deepEqual([before.discoveries, before.businessCalls, before.modelRequests], [1, 1, 3]);
  const original = await records(peer);
  f.config.privateChat.toolTrace = false;
  assert.equal((await peer.rpc(method, coords(peer, turnId))).error?.code, 'capability/unavailable');
  const fallback = await f.open();
  assert.equal(fallback.context.toolTrace, undefined);
  assert.deepEqual((await records(fallback)).operations, original.operations);
  const next = await f.turn(fallback, [read]);
  assert.match(next.terminal.text, /核对月结/);
  assert.equal(operations(await records(fallback), next.turnId)[0].total, 1);
  f.config.privateChat.toolTrace = true;
  assert.deepEqual(await detail(peer, turnId), unavailable);
  assert.equal((await fallback.rpc(method, coords(fallback, next.turnId))).error?.code, 'capability/unavailable');
  assert.deepEqual([f.model.calls.length, f.reads.length], [5, 2]);
});

test('H17 原授权版本变化后旧详情不能复活，签名策略撤销登记时关闭原连接', async t => {
  const f = await loop(t), peer = await f.open();
  const { botId, accountId } = peer.context;
  f.insert('核对月结');
  const { turnId } = await f.turn(peer, [read]);
  assert.equal((await detail(peer, turnId)).businessCalls, 1);
  f.ledger.setDshDispatchEnabled(botId, accountId, false);
  assert.deepEqual(await detail(peer, turnId), unavailable);
  f.ledger.setDshDispatchEnabled(botId, accountId, true);
  assert.deepEqual(await detail(peer, turnId), unavailable);
  const fresh = await f.open();
  f.insert('核对月结');
  const next = await f.turn(fresh, [read]);
  assert.equal((await detail(fresh, next.turnId)).businessCalls, 1);
  f.revoke();
  await f.server.enforcePolicyNow();
  for (const client of [peer, fresh]) {
    const frame = await client.waitForFrame(frame => frame.t === 'bot/access/revoked');
    assert.equal(frame.reason, 'registration_revoked');
  }
  const authorized = await f.open(1);
  await history(authorized);
  assert.deepEqual(await detail(authorized, next.turnId), unavailable);
  assert.equal(f.reads.length, 2);
});

test('H17 另一设备清空进行时、清空后及迟到的引擎回调均不可恢复旧详情', async t => {
  const f = await loop(t), peer = await f.open(), second = await f.open(1);
  f.insert('核对月结');
  const { turnId } = await f.turn(peer, [read]);
  const trace = await detail(peer, turnId);
  assert.equal(trace.businessCalls, 1);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const clear = f.engine.clearThread.bind(f.engine);
  f.engine.clearThread = async (...args) => {
    started.resolve();
    await release.promise;
    return clear(...args);
  };
  const clearing = second.rpc('bot/thread/clear', { threadId: second.threadId });
  try {
    await Promise.race([started.promise, clearing.then(() => assert.fail('clear did not reach engine'))]);
    assert.deepEqual(await detail(peer, turnId), unavailable);
    f.captures.get(turnId)(turnId, trace);
    assert.deepEqual(await detail(peer, turnId), unavailable);
  } finally { release.resolve(); }
  const result = await clearing;
  assert.equal(result.ok, true, result.error?.code);
  assert.deepEqual(await detail(peer, turnId), unavailable);
  assert.deepEqual((await records(peer)).operations, []);
  assert.deepEqual((await history(peer)).items, []);
  const sub = await rpc(peer, 'bot/turn/subscribe', { turnId, threadId: peer.threadId, afterSeq: 0 });
  assert.deepEqual([sub.replayed, sub.turnId], [0, null]);
  assert.deepEqual([f.model.calls.length, f.reads.length], [2, 1]);
});

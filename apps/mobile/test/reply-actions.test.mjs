import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_TURN_STATUS, BOT_CAP_REPLY_ACTIONS, BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_THREAD_SUGGEST } from '@dsh-mobile/protocol';

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = '1';
process.env.EXPO_PUBLIC_CETUS_REPLY_ACTIONS = '1';
const { BotStore } = await import('../src/store/bot-store.ts');
const { BotCache } = await import('../src/store/bot-cache.ts');
const { ACTION_REQUESTS_KEY } = await import('../src/store/private-requests.ts');
const { createTaskHarness, waitFor } = await import('./support/bot-task-harness.mjs');
const threadId = 'thr_main';
const operationId = 'op_AAECAwQFBgcICQoLDA0ODw';
const source = { sourceKind: 'assistant', sourceMessageId: 'm1', threadId, turnId: 't1', requestId: 'r1', sourceRevision: 1 };
const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_TURN_STATUS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_REPLY_ACTIONS];
const base = { schemaVersion: 1 };
const read = requestId => ({ ...base, operationId, requestId, kind: 'read', turnId: 't2' });

async function fixture(t, { approval, echo, legacy, onCall, kinds = ['query'], ttl = 60_000, origin = source, operations = [] } = {}) {
  const h = await createTaskHarness(t, {
    caps: legacy ? caps.slice(0, -1) : approval ? [...caps, BOT_CAP_PRIVATE_APPROVAL] : caps,
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, turnStatus: true, privateRecords: true,
      ...(!legacy && !echo && { replyActions: true }), ...(approval && { privateApproval: true }) },
    history: () => [{ messageId: 'm1', role: 'assistant', text: '查询需求，制定计划，保存到 Notion', createdAt: 1000 }],
  });
  h.setHandler(({ method, args }, reply, fail, ws) => {
    if (onCall?.(method, args, reply, ws, h, fail)) return true;
    const serverTime = Date.now();
    if (method === 'bot/private/records') reply({ ...base, serverTime, snapshotRevision: 1,
      cards: [], tasks: [], operations: args.threadId === threadId && args.filter === 'all' ? operations : [] });
    else if (method === 'bot/action/list') reply({ ...base, serverTime, setRevision: 1, items:
      args.sourceMessageId === 'retire' || args.threadId !== threadId ? [] : kinds.map(kind => ({ kind, labelKey: kind, iconKey: kind,
        source: origin, actionId: `a_${kind}_${args.displayGeneration}`, setRevision: 1, expiresAt: serverTime + ttl })) });
    else return false;
    return true;
  });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  await waitFor(() => active()?.privateOperations && active().threads.length === 2);
  const calls = method => h.rpcCalls.filter(c => c.method === method).map(c => c.args);
  return { ...h, active, calls, actions: h.store.replyActions.get, socket: [...h.activeSockets][0] };
}

test('build-time gates default on, respect opt-outs and preserve thread suggestions', () => {
  for (const [chat, flag, expected] of [['1', undefined, true], ['1', '0', false], ['0', '1', false], ['1', '1', true]]) {
    const env = { ...process.env, EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2: chat, EXPO_PUBLIC_CETUS_REPLY_ACTIONS: flag };
    const source = `import { createTaskHarness } from '${new URL('./support/bot-task-harness.mjs', import.meta.url)}';
      const callbacks=[]; const h=await createTaskHarness({after:f=>callbacks.push(f)}, {caps:['${BOT_CAP_CORE}']});
      await h.store.openBot(h.nodeId,h.botId); console.log(JSON.stringify(h.observedOffers[0].caps));
      for(const done of callbacks.reverse()) await done();`;
    const offered = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', source], { env, encoding: 'utf8' }));
    assert.equal(offered.includes(BOT_CAP_REPLY_ACTIONS), expected);
    assert.ok(offered.includes(BOT_CAP_THREAD_SUGGEST));
  }
});

test('signed legacy and echo-only sessions never issue action RPCs or infer buttons from text', async t => {
  for (const options of [{ legacy: true }, { echo: true }]) {
    const h = await fixture(t, options);
    await h.store.refreshPrivateRecords();
    assert.deepEqual(h.actions(), []);
    assert.deepEqual(h.calls('bot/action/list'), []);
    await assert.rejects(h.store.connection.rpc('bot/action/list', { ...base, threadId, displayGeneration: 1 }), { code: 'capability/unavailable' });
  }
});

test('source, space, approval, dispatch and task gates, strict lookup namespace and invocation response identity', async t => {
  const h = await fixture(t, { kinds: ['save', 'dispatch', 'query'], onCall(method, args, reply) {
    if (method === 'bot/action/invoke') reply(read('other'));
    else if (method === 'bot/private/lookup') reply({ ...base, state: 'recorded', ref: { kind: 'card', confirmId: 'wrong' } });
    else return false;
    return true;
  } });
  await waitFor(() => h.actions().length);
  assert.deepEqual(h.actions().map(a => a.kind), ['query']);
  const conn = h.store.connection;
  await assert.rejects(conn.rpc('bot/private/lookup', { ...base, threadId, namespace: 'decide', operationId }), { code: 'capability/unavailable' });
  await assert.rejects(conn.rpc('bot/private/lookup', { ...base, threadId, namespace: 'action', requestId: 'r2' }), { code: 'protocol/bad-frame' });
  const args = { ...base, threadId, actionId: 'a', setRevision: 1, sourceMessageId: 'm1', requestId: 'r2' };
  await assert.rejects(conn.rpc('bot/action/invoke', { ...args, text: 'injected' }), { code: 'protocol/args-invalid' });
  await assert.rejects(conn.rpc('bot/action/invoke', args), { code: 'protocol/bad-frame' });
  for (const patch of [{ sourceMessageId: 'other' }, { threadId: 'thr_second' }, { spaceId: 's', contextId: 'c' }]) {
    const bad = await fixture(t, { origin: { ...source, ...patch }, kinds: ['query', 'locateTask'] });
    await waitFor(() => bad.calls('bot/action/list').length);
    await bad.store.refreshReplyActions();
    assert.deepEqual(bad.actions(), []);
  }
});

test('a peer withdrawal retires only its displayed revision and a delayed notice cannot remove the replacement', async t => {
  let revision = 10;
  const h = await fixture(t, { approval: true, onCall(method, args, reply) {
    if (method !== 'bot/action/list') return false;
    const setRevision = ++revision;
    reply({ ...base, serverTime: Date.now(), setRevision, items: [{ kind: 'save', labelKey: 'save', iconKey: 'save',
      actionId: `save_${setRevision}`, source, setRevision, expiresAt: Date.now() + 60000 }] });
    return true;
  } });
  await waitFor(() => h.actions().length);
  const [old] = h.actions();
  const notify = () => h.socket.send(JSON.stringify({ ...base, t: 'bot/private/changed', kind: 'action', id: 'retire',
    threadId, revision: old.setRevision }));
  notify();
  await waitFor(() => h.actions()[0]?.setRevision > old.setRevision);
  const [replacement] = h.actions();
  notify();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.actions()[0], replacement);
  assert.equal(await h.store.invokeReplyAction(old), null);
  assert.equal(h.calls('bot/action/invoke').length, 0);
});

test('topic switches send retire and reject stale buttons, expiry only refreshes action subscribers', async t => {
  const h = await fixture(t, { ttl: 300 });
  await waitFor(() => h.actions().length);
  const [first] = h.actions();
  await h.store.selectThread('thr_second');
  assert.deepEqual(h.actions(), []);
  await h.store.selectThread(threadId);
  await waitFor(() => h.actions().length);
  assert.notEqual(h.actions()[0].actionId, first.actionId);
  assert.equal(await h.store.invokeReplyAction(first), null);
  const calls = h.calls('bot/action/list');
  assert.ok(calls.some(a => a.threadId === threadId && a.sourceMessageId === 'retire'));
  assert.ok(calls.every((call, i) => !i || call.displayGeneration > calls[i-1].displayGeneration));
  const [next] = h.actions();
  const snapshot = h.active();
  await waitFor(() => !h.actions().length);
  assert.equal(snapshot, h.active());
  assert.equal(await h.store.invokeReplyAction(next), null);
  assert.deepEqual(h.calls('bot/action/invoke'), []);
});

test('storage failure and a switch during reservation prevent dispatch; no executable action goes to disk', async t => {
  const h = await fixture(t);
  await waitFor(() => h.actions().length);
  const write = h.storage.set;
  h.storage.set = (key, value) => key === ACTION_REQUESTS_KEY ? undefined : write(key, value);
  assert.equal(await h.store.invokeReplyAction(h.actions()[0]), null);
  const barrier = Promise.withResolvers(), entered = Promise.withResolvers();
  h.storage.set = async (key, value) => {
    if (key === ACTION_REQUESTS_KEY) { entered.resolve(value); await barrier.promise; }
    await write(key, value);
  };
  // Random base64url IDs can contain "m1". Check the complete journal against the live coordinates.
  const owner = h.store.requestOwner();
  const collision = Buffer.from(`m1${'A'.repeat(20)}`, 'base64url');
  t.mock.method(h.crypto, 'randomBytes', async () => collision, { times: 1 });
  const call = h.store.invokeReplyAction(h.actions()[0]);
  const raw = await entered.promise;
  const rows = JSON.parse(raw);
  const [{ createdAt }] = rows;
  const { requestId } = h.store.invokingAction;
  assert.equal(requestId, `req_${collision.toString('base64url')}`);
  assert.ok(Number.isSafeInteger(createdAt) && createdAt > 0);
  const { scope, login, nodeId, botId, registrationEpoch, registrationId, grant } = owner;
  assert.deepEqual(rows, [{ scope, login, nodeId, botId, registrationEpoch, registrationId, grant,
    threadId, namespace: 'action', requestId, createdAt }]);
  await h.store.selectThread('thr_second');
  barrier.resolve();
  assert.equal(await call, null);
  assert.deepEqual(h.calls('bot/action/invoke'), []);
  assert.deepEqual(await h.cache.requests.actions(h.store.privateDraftOwner()), []);
});

test('terminal before invoke response stays final, changing source invalidates siblings, never uses turn/send', async t => {
  const h = await fixture(t, { kinds: ['query', 'brief'], onCall(method, args, reply, ws) {
    if (method !== 'bot/action/invoke') return false;
    ws.send(JSON.stringify({ t: 'bot/turn/terminal', threadId, requestId: args.requestId, turnId: 't2', seq: 1,
      status: 'completed', text: '真实结果', finishedAt: Date.now() }));
    reply(read(args.requestId)); return true;
  } });
  await waitFor(() => h.actions().length);
  const [a, b] = h.actions();
  const [result, duplicate] = await Promise.all([h.store.invokeReplyAction(a), h.store.invokeReplyAction(b)]);
  assert.equal(result.kind, 'read');
  assert.equal(duplicate, null);
  assert.equal(h.active().messages.at(-1).text, '真实结果');
  assert.equal(h.active().inFlightRequest, null);
  assert.deepEqual(await h.cache.requests.actions(h.store.privateDraftOwner()), []);
  assert.equal(h.calls('bot/action/invoke').length, 1);
  assert.deepEqual(h.calls('bot/turn/send'), []);
});

async function reopen(t, h) {
  h.store.closeBot();
  const cache = new BotCache(h.storage);
  await cache.init(h.session);
  const fresh = new BotStore({ cache, account: h.account, publicTransport: h.publicTransport, crypto: h.crypto });
  t.after(() => { fresh.setForeground(false); fresh.closeBot(); });
  fresh.syncSession();
  fresh.confirmRegistration({ registrationId: h.registrationId, epoch: h.regEpoch() });
  fresh.setForeground(true);
  await fresh.openBot(h.nodeId, h.botId);
  return fresh;
}

test('reserved read without turn acceptance survives restart, checks original request only and never replays', async t => {
  const h = await fixture(t, { onCall(method, args, reply) {
    if (method === 'bot/action/invoke') reply(read(args.requestId));
    else if (method === 'bot/private/lookup') reply({ ...base, state: 'recorded', ref: { kind: 'action', value: read(args.requestId) } });
    else if (method === 'bot/turn/status') reply({ requestId: args.requestId, status: 'unknown' });
    else return false;
    return true;
  } });
  await waitFor(() => h.actions().length);
  const result = await h.store.invokeReplyAction(h.actions()[0]);
  await waitFor(() => h.active().actionUncertain);
  const prior = h.calls('bot/private/lookup').length;
  const fresh = await reopen(t, h);
  await waitFor(() => fresh.getSnapshot().active?.actionUncertain);
  assert.ok(h.calls('bot/private/lookup').length > prior);
  for (const lookup of h.calls('bot/private/lookup')) assert.deepEqual(lookup, { ...base, threadId, namespace: 'action', requestId: result.requestId });
  assert.equal(h.calls('bot/action/invoke').length, 1);
  assert.deepEqual(fresh.replyActions.get(), []);
  const cache = fresh.options.cache;
  cache.retireBot(h.nodeId, h.botId);
  assert.deepEqual(await cache.requests.actions(fresh.privateDraftOwner()), []);
});

function nextReply(method, args, reply) {
  if (args.threadId && args.threadId !== threadId) return false;
  if (method === 'bot/history') reply({ threadId, items: [{ role: 'assistant', messageId: 'm3', text: '新的回复', createdAt: 3000 }],
    hasMore: false, nextCursor: null });
  else if (method === 'bot/action/list') reply({ ...base, serverTime: Date.now(), setRevision: 3,
    items: args.sourceMessageId === 'retire' ? [] : [{ actionId: 'a_fresh', kind: 'query', labelKey: 'query', iconKey: 'query',
      source: { ...source, sourceMessageId: 'm3', requestId: 'r3', turnId: 't3' }, setRevision: 3, expiresAt: Date.now() + 60000 }] });
  else return false;
  return true;
}

for (const refusal of ['turn/quota-exceeded', 'turn/busy', 'turn/request-id-conflict']) {
  test(`action admission ${refusal} retires only that click and allows a fresh reply`, async t => {
    let fresh = false;
    const h = await fixture(t, { onCall(method, args, reply, ws, harness, fail) {
      if (method !== 'bot/action/invoke') return fresh && nextReply(method, args, reply);
      fail(refusal, 'not admitted');
      return true;
    } });
    await waitFor(() => h.actions().length);
    assert.equal(await h.store.invokeReplyAction(h.actions()[0]), null);
    if (refusal === 'turn/quota-exceeded') assert.match(h.active().lastError, /额度/);
    assert.deepEqual(await h.cache.requests.actions(h.store.privateDraftOwner()), []);
    fresh = true;
    await h.store.selectThread('thr_second');
    await h.store.selectThread(threadId);
    await waitFor(() => h.actions()[0]?.actionId === 'a_fresh');
    assert.equal(h.calls('bot/action/invoke').length, 1);
    assert.deepEqual(h.calls('bot/private/lookup'), []);
    assert.ok(!h.active().actionUncertain);
  });
}

for (const result of ['turn/quota-exceeded', 'turn/busy', 'turn/request-id-conflict', 'unknown', 'permission/denied']) {
  test(`lost action response, restart and lookup ${result} never replay the click`, async t => {
    let dropped = false;
    const h = await fixture(t, { onCall(method, args, reply, ws, harness, fail) {
      if (method === 'bot/action/invoke') { dropped = true; ws.close(1001, 'dropped'); }
      else if (method === 'bot/private/lookup') {
        if (result === 'unknown') reply({ ...base, state: 'unknown' });
        else fail(result, 'lookup failure');
      } else return dropped && nextReply(method, args, reply);
      return true;
    } });
    await waitFor(() => h.actions().length);
    const scope = h.store.privateDraftOwner();
    assert.equal(await h.store.invokeReplyAction(h.actions()[0]), null);
    const [{ requestId }] = h.calls('bot/action/invoke');
    assert.deepEqual((await h.cache.requests.actions(scope)).map(row => row.requestId), [requestId]);
    const fresh = await reopen(t, h);
    const unresolved = result === 'unknown' || result === 'permission/denied';
    await waitFor(() => unresolved ? fresh.getSnapshot().active?.actionUncertain : fresh.replyActions.get()[0]?.actionId === 'a_fresh');
    assert.equal(!!fresh.getSnapshot().active.actionUncertain, unresolved);
    assert.equal(fresh.replyActions.get().length, unresolved ? 0 : 1);
    assert.ok(h.calls('bot/private/lookup').length);
    for (const lookup of h.calls('bot/private/lookup')) assert.deepEqual(lookup, { ...base, threadId, namespace: 'action', requestId });
    assert.equal(h.calls('bot/action/invoke').length, 1);
  });
}

for (const mode of ['not_dispatched', 'unknown', 'missingTurn', 'wrongTurn', 'wrongRequest', 'wrongRef', 'pending', 'denied']) {
  test(`restart checks original action before retiring a non-dispatched read · ${mode}`, async t => {
    let dropped = false;
    const h = await fixture(t, { onCall(method, args, reply, ws, harness, fail) {
      if (method === 'bot/action/invoke') { dropped = true; ws.close(1001, 'lost'); }
      else if (method === 'bot/private/lookup') {
        if (mode === 'pending') reply({ ...base, state: 'pending' });
        else reply({ ...base, state: 'recorded', ref: { kind: 'action', value: read(mode === 'wrongRef' ? 'different' : args.requestId) } });
      } else if (method === 'bot/turn/status') {
        if (mode === 'denied') fail('permission/denied', 'denied');
        else reply({ requestId: mode === 'wrongRequest' ? 'other' : args.requestId,
          status: mode === 'unknown' ? 'unknown' : 'not_dispatched',
          ...(mode !== 'missingTurn' && { turnId: mode === 'wrongTurn' ? 'other' : 't2' }) });
      } else return dropped && nextReply(method, args, reply);
      return true;
    } });
    await waitFor(() => h.actions().length);
    const owner = h.store.requestOwner();
    const unrelated = { namespace: 'action', threadId: 'thr_second', requestId: 'unrelated', createdAt: Date.now() };
    assert.ok(await h.cache.requests.reserve(owner, unrelated));
    await h.store.invokeReplyAction(h.actions()[0]);
    const [{ requestId }] = h.calls('bot/action/invoke');
    const reopened = await reopen(t, h);
    const active = () => reopened.getSnapshot().active;
    const proved = mode === 'not_dispatched';
    await waitFor(() => proved ? reopened.replyActions.get()[0]?.actionId === 'a_fresh' : active()?.actionUncertain);
    const ids = (await reopened.options.cache.requests.actions(owner.scope)).map(r => r.requestId);
    assert.deepEqual(ids, proved ? ['unrelated'] : ['unrelated', requestId]);
    assert.equal(!!active().actionUncertain, !proved);
    if (proved) assert.match(active().lastError, /未执行/);
    else assert.deepEqual(reopened.replyActions.get(), []);
    assert.deepEqual(active().messages.map(m => m.messageId), ['m3']);
    assert.equal(h.calls('bot/action/invoke').length, 1);
    assert.deepEqual(h.calls('bot/turn/send'), []);
    for (const args of h.calls('bot/turn/status')) assert.deepEqual(args, { requestId, threadId });
  });
}

for (const clear of ['success', 'rollback']) test(`thread clear ${clear} scopes pending actions and survives restart`, async t => {
  let fresh = false;
  const h = await fixture(t, { onCall(method, args, reply, ws, harness, fail) {
    if (method === 'bot/action/invoke') reply(read(args.requestId));
    else if (method === 'bot/private/lookup') reply({ ...base, state: 'unknown' });
    else if (method === 'bot/thread/clear' && clear === 'rollback') fail('turn/busy', 'rollback');
    else return fresh && nextReply(method, args, reply);
    return true;
  } });
  await waitFor(() => h.actions().length);
  const { requestId } = await h.store.invokeReplyAction(h.actions()[0]);
  await waitFor(() => h.active().actionUncertain);
  const owner = h.store.requestOwner();
  const other = { ...owner, scope: 'b'.repeat(64), botId: 'other' };
  const action = { threadId, namespace: 'action', requestId, createdAt: Date.now() };
  const journal = h.cache.requests;
  assert.ok(await journal.reserve(other, action));
  assert.ok(await journal.reserve(owner, { ...action, threadId: 'thr_second', requestId: 'elsewhere' }));
  assert.ok(await journal.reserve(owner, { ...action, namespace: 'decide', confirmId: 'approval' }));
  assert.ok(await journal.reserve(owner, { ...action, namespace: 'turn', requestId: 'normal', continued: true }));
  const independent = await journal.list(owner.scope);
  if (clear === 'rollback') await assert.rejects(h.store.clearThread(threadId), { code: 'turn/busy' });
  else await h.store.clearThread(threadId);
  assert.deepEqual((await journal.actions(owner.scope)).map(row => row.requestId), clear === 'success' ? ['elsewhere'] : [requestId, 'elsewhere']);
  assert.deepEqual((await journal.actions(other.scope)).map(row => row.requestId), [requestId]);
  assert.deepEqual(await journal.list(owner.scope), independent);
  const before = h.calls('bot/private/lookup').length;
  fresh = true;
  const store = await reopen(t, h);
  await waitFor(() => clear === 'success' ? store.replyActions.get()[0]?.actionId === 'a_fresh' : store.getSnapshot().active?.actionUncertain);
  assert.equal(!!store.getSnapshot().active.actionUncertain, clear === 'rollback');
  assert.equal(h.calls('bot/private/lookup').length > before, clear === 'rollback');
  assert.equal(h.calls('bot/action/invoke').length, 1);
});

test('clearing while invocation is in flight rejects the late terminal and response without unlocking a new click', async t => {
  const replies = [];
  let fresh = false;
  const h = await fixture(t, { onCall(method, args, reply, ws) {
    if (method !== 'bot/action/invoke') return fresh && nextReply(method, args, reply);
    replies.push(() => {
      ws.send(JSON.stringify({ t: 'bot/turn/terminal', threadId, requestId: args.requestId, turnId: 't2', seq: 1,
        status: 'completed', text: '旧回合', finishedAt: Date.now() }));
      reply(read(args.requestId));
    });
    return true;
  } });
  await waitFor(() => h.actions().length);
  const old = h.store.invokeReplyAction(h.actions()[0]);
  await waitFor(() => replies.length === 1);
  await h.store.clearThread(threadId);
  fresh = true;
  await h.store.selectThread('thr_second');
  await h.store.selectThread(threadId);
  await waitFor(() => h.actions()[0]?.actionId === 'a_fresh');
  const current = h.store.invokeReplyAction(h.actions()[0]);
  await waitFor(() => replies.length === 2);
  replies[0]();
  assert.equal(await old, null);
  assert.deepEqual(h.active().messages.map(m => m.messageId), ['m3']);
  assert.equal(h.store.invokingAction.requestId, h.calls('bot/action/invoke')[1].requestId);
  assert.deepEqual((await h.cache.requests.actions(h.store.privateDraftOwner())).map(row => row.requestId), [h.calls('bot/action/invoke')[1].requestId]);
  replies[1]();
  await current;
});

test('a stopped read binds the operation ID and revision, not the user message behind the record', async t => {
  const op = { operationId, source: { ...source, sourceKind: 'user', sourceMessageId: 'user:t1' }, revision: 5,
    at: 2000, label: '已停止', total: 1, truncated: false,
    steps: [{ toolCallId: 'call', label: '查询', order: 1, revision: 1, state: 'stopped' }] };
  const origin = { ...source, sourceKind: 'operation', sourceMessageId: operationId, sourceRevision: op.revision };
  const h = await fixture(t, { origin, operations: [op], kinds: ['locateApproval'], approval: true,
    onCall(method, args, reply) {
      if (method !== 'bot/action/invoke') return false;
      reply({ ...base, requestId: args.requestId, operationId, kind: 'navigate', target: 'approval', ref: 'cf1' });
      return true;
    } });
  await waitFor(() => h.actions().length);
  const result = await h.store.invokeReplyAction(h.actions()[0]);
  assert.equal(result.ref, 'cf1');
  assert.equal(h.calls('bot/action/invoke')[0].sourceMessageId, op.operationId);
  assert.deepEqual(h.calls('bot/private/decide'), []);
});

test('save opens only the precise detached preview, never submits a decision or chat message', async t => {
  const card = { confirmId: 'cf7', toolCallId: 'c7', turnId: 't1', argsDigest: 'a'.repeat(64), source,
    decision: 'pending', execution: 'not_started', revision: 1, mode: 'detached', title: '添加评论', target: '议题', impact: '新增一条评论',
    risk: '项目成员可见', needsSecondCheck: true, allowTurnGrant: false, updatedAt: Date.now(), expiresAt: Date.now() + 120_000 };
  const h = await fixture(t, { approval: true, kinds: ['save'], onCall(method, args, reply) {
    if (method === 'bot/action/invoke') reply({ ...base, requestId: args.requestId, operationId, kind: 'approval', confirmId: card.confirmId });
    else if (method === 'bot/private/card') reply({ ...base, card, complete: true, details: [{ label: '内容', value: '预览正文' }] });
    else return false;
    return true;
  } });
  await waitFor(() => h.actions().length);
  assert.equal((await h.store.invokeReplyAction(h.actions()[0])).confirmId, card.confirmId);
  assert.deepEqual(h.calls('bot/private/card'), [{ ...base, threadId, confirmId: card.confirmId }]);
  assert.deepEqual(h.calls('bot/private/decide'), []);
  assert.deepEqual(h.calls('bot/turn/send'), []);
});

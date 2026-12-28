import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { json } from 'node:stream/consumers';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { botMainThreadId, parseBotModelOptions, parseBotServerFrame, parseBotThreadListResponse,
  parseBotTurnStatusResponse, parsePersonalOperation, parsePersonalRpc } from '@dsh-mobile/protocol';
import { PersonalStore } from '@dsh-mobile/protocol/personal-store';
import { removeEngineFixtureDir } from './engine-fixture-cleanup.mjs';

const { dispatchPersonal } = await import(new URL('./personal-dispatch.js', import.meta.resolve('@dsh-mobile/protocol/personal-target')));
const id = (size = 16) => randomBytes(size).toString('base64url');
const op = () => randomBytes(16).toString('hex');
const secret = 'synthetic-provider-key';
const denied = { code: 'permission/denied' };
const write = (method, args, operationId = op()) => ({ method, operationId, args });
const send = (threadId, text, operationId = op()) => write('bot/turn/send', { threadId, requestId: operationId, text }, operationId);
const history = (threadId, options) => ({ method: 'bot/history', args: { threadId, ...options } });
const status = (threadId, requestId) => ({ method: 'bot/turn/status', args: { threadId, requestId } });
const receipt = operationId => ({ method: 'personal/operation/get', args: { operationId } });
const turnEvent = (res, model, delta, finish_reason = null, usage) => res.write(`data: ${JSON.stringify({
  id: 'chatcmpl-synthetic', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }], usage,
})}\r\n\r\n`);

async function fixture(t, options = {}) {
  const requests = [], unexpected = [];
  const state = { catalog: ['probe/text', 'probe/second'], mode: 'ok', offline: false, burst: 0 };
  const server = createServer(async (request, response) => {
    if (request.url !== '/v1/chat/completions' || request.method !== 'POST') {
      unexpected.push(request.url); response.writeHead(404); return response.end();
    }
    const body = await json(request);
    requests.push({ body, headers: request.headers });
    if (state.mode === 'redirect' || state.mode === 'redirect308') {
      response.writeHead(state.mode === 'redirect' ? 307 : 308, { location: '/forbidden' }); return response.end();
    }
    if (state.mode === 'error') { response.writeHead(503); return response.end(`bad: ${secret}`); }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (state.mode === 'tools') {
      turnEvent(response, body.model, { tool_calls: [{ index: 0, type: 'function', function: { name: 'search', arguments: '{}' } }] }, 'tool_calls');
      return response.end('data: [DONE]\n\n');
    }
    if (state.mode === 'echo') {
      turnEvent(response, body.model, { content: secret.slice(0, -1) });
      turnEvent(response, body.model, { content: secret.slice(-1) }, 'stop');
      return response.end('data: [DONE]\n\n');
    }
    turnEvent(response, body.model, { role: 'assistant', content: '回' });
    if (state.mode === 'drop') return response.end();
    for (let i = 0; i < state.burst; i++) turnEvent(response, body.model, { content: '片' });
    if (state.pause) await state.pause;
    turnEvent(response, body.model, { content: '复' });
    turnEvent(response, body.model, {}, state.mode === 'length' ? 'length' : 'stop',
      state.mode === 'estimate' ? undefined : { prompt_tokens: 25, completion_tokens: 2, total_tokens: 27 });
    response.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, init) => {
    if (String(input) !== `${baseUrl}/chat/completions`) { unexpected.push('outbound'); throw new Error('unexpected endpoint'); }
    assert.equal(init.redirect, 'error');
    return realFetch(input, init);
  });
  const dataDir = realpathSync.native(mkdtempSync(join(process.cwd(), '.test-personal-chat-')));
  const identity = { kind: 'bot', targetId: id(), signKey: id(32), pin: id(32) };
  const ownerId = id(), botId = `bp_${op()}`, main = botMainThreadId(botId, ownerId);
  const config = { providerId: 'probe', baseUrl, name: '测试', definitionRev: 1, policyRev: 1,
    defaultModel: 'probe/text', allowedModels: [...state.catalog], apiKeyEnv: 'SYNTHETIC_KEY',
    maxDailyTurns: 100, maxDailyTokens: 200000, ...options };
  for (const name of ['ledger', 'mastra']) {
    const db = new DatabaseSync(join(dataDir, `${name}.sqlite`));
    db.exec('CREATE TABLE cetus_personal_owner (evidence TEXT)'); db.close();
  }
  let chat, store = new PersonalStore(dataDir, identity, true);
  t.after(async () => {
    state.resume?.();
    await chat?.close();
    store.close(); server.closeAllConnections(); server.close();
    await removeEngineFixtureDir(dataDir);
    assert.deepEqual(unexpected, []);
  });
  const { PersonalChat, PERSONAL_BOT_CAPS, personalBotWitness } = await import('../lib/personal-chat.js');
  const node = { dataDir, ownerId, botId, mainThreadId: main, nodeId: identity.targetId, keys: { get store() { return store; } }, config,
    recheck(rev) { if (rev !== undefined && rev !== config.policyRev) throw Object.assign(new Error('changed'), denied); },
    async models(rev) {
      this.recheck(rev);
      if (state.offline) throw Object.assign(new Error('offline'), { code: 'authority/unavailable' });
      return state.catalog.filter(model => config.allowedModels.includes(model));
    },
    async resolveModel(model, rev) {
      await state.onResolve?.();
      if (!(await this.models(rev)).includes(model)) throw Object.assign(new Error('denied'), { code: 'turn/model-not-allowed' });
      return { id: model, apiKey: secret, api: 'chat', url: baseUrl };
    } };
  async function restart() {
    if (chat) { await chat.close(); store.close(); store = new PersonalStore(dataDir, identity); }
    chat = await PersonalChat.open(node);
  }
  await restart();
  const bind = (actions = ['bot.read', 'bot.chat', 'bot.model']) => store.bind({ bindingId: id(), deviceKey: id(32),
    deviceName: '手机', witness: personalBotWitness(node), scope: { rules: [{ type: 'bot', id: botId, actions }] } });
  async function connect(binding = bind(), caps = [...PERSONAL_BOT_CAPS, 'personal/operation/get']) {
    const events = [], notify = new EventEmitter();
    let closed = false;
    const peer = { ...binding, connectionId: id(), caps,
      recheck() { if (closed || store.get(binding.bindingId)?.grantRev !== binding.grantRev) throw Object.assign(new Error('closed'), denied); },
      emit(frame) { this.recheck(); events.push(frame); notify.emit(frame.t, frame); notify.emit('frame', frame); },
      settleTurn(operationId, turnId, next) {
        this.recheck();
        if (state.loseReceipt) throw new Error('simulated interruption after message commit');
        const current = store.lookup(binding.bindingId, binding.grantRev, operationId);
        assert.equal(current.resultId, turnId);
        if (current.status !== next) store.mark(binding.bindingId, binding.grantRev, operationId, next, turnId);
      } };
    const service = await chat.connect(peer);
    const rpc = req => {
      const parsed = parsePersonalRpc({ t: 'req', id: id(), args: {}, ...req }, 'bot');
      assert.ok(parsed, req.method);
      return dispatchPersonal(store, peer, service, parsed);
    };
    const next = async (type = 'terminal') => (await once(notify, `bot/turn/${type}`, { signal: AbortSignal.timeout(7000) }))[0];
    return { binding, events, rpc, next, onFrame(fn) { notify.on('frame', fn); }, close() { closed = true; service.close(); } };
  }
  return { node, main, state, config, requests, restart, connect, bind,
    pause() { state.pause = new Promise(resolve => { state.resume = resolve; }); } };
}

// On Windows the native libSQL driver releases statement handles during collection. Give
// the shared fixture cleanup access to gc without changing the flags of other test files.
if (process.platform === 'win32' && !globalThis.gc) {
  test('personal Mastra integration with native Windows handle cleanup', () => {
    const { NODE_TEST_CONTEXT: ignored, ...env } = process.env;
    const child = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url)],
      { env, stdio: 'inherit', timeout: 90_000 });
    if (child.error) throw child.error;
    assert.equal(child.status, 0);
  });
} else {
test('Mastra runs a single approved text-only request, streams valid frames and commits only the active topic', async t => {
  const f = await fixture(t), phone = await f.connect();
  const list = await phone.rpc({ method: 'bot/thread/list' });
  assert.equal(parseBotThreadListResponse(list).threads[0].threadId, f.main);
  const { thread } = await phone.rpc(write('bot/thread/create', { title: '计划' }));
  const choice = await phone.rpc({ method: 'bot/model/options' });
  assert.equal(parseBotModelOptions(choice).selectedModel, 'probe/text');
  assert.deepEqual(await phone.rpc(write('bot/model/set', { model: 'probe/second' })), { model: 'probe/second' });
  const request = send(thread.threadId, '安排星期三');
  const first = await phone.rpc(request);
  assert.deepEqual(first, { status: 'started', model: 'probe/second', requestId: request.operationId, threadId: thread.threadId, turnId: first.turnId });
  const end = await phone.next();
  assert.deepEqual(phone.events.map(e => e.seq), [1, 2, 3]);
  for (const event of phone.events) assert.deepEqual(parseBotServerFrame(JSON.stringify(event)), event);
  assert.equal(end.status, 'completed');
  assert.equal(end.text, '回复');
  assert.equal(end.usage.totalTokens, 27);
  const { body, headers } = f.requests[0];
  assert.equal(headers.authorization, `Bearer ${secret}`);
  assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'stream', 'stream_options']);
  assert.equal(body.model, 'second');
  assert.equal(body.stream, true);
  assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);
  assert.equal(body.messages.at(-1).content, '安排星期三');
  assert.deepEqual(parseBotTurnStatusResponse(await phone.rpc(status(thread.threadId, request.operationId))),
    { requestId: request.operationId, turnId: first.turnId, status: 'completed' });
  assert.equal(parsePersonalOperation(await phone.rpc(request)).status, 'completed');
  await assert.rejects(phone.rpc(send(thread.threadId, '改写', request.operationId)), { code: 'operation/conflict' });
  assert.equal(f.requests.length, 1);
  await phone.rpc(send(thread.threadId, '继续'));
  await phone.next();
  assert.deepEqual(f.requests[1].body.messages.slice(1).map(m => m.content), ['安排星期三', '回复', '继续']);
  assert.deepEqual((await phone.rpc(history(f.main))).items, []);
  const page = await phone.rpc(history(thread.threadId, { order: 'recent', limit: 2 }));
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.items.map(item => item.text), ['继续', '回复']);
  const older = await phone.rpc(history(thread.threadId, { order: 'recent', limit: 2, cursor: page.nextCursor }));
  assert.equal(older.nextCursor, null);
  assert.deepEqual(older.items.map(item => item.text), ['安排星期三', '回复']);
  assert.equal(older.items[1].messageId, end.assistantMessageId);
  await assert.rejects(phone.rpc(history(f.main, { order: 'recent', cursor: page.nextCursor })), { code: 'protocol/args-invalid' });
  await assert.rejects(phone.rpc(history(thread.threadId, { cursor: page.nextCursor })), { code: 'protocol/args-invalid' });
  await phone.rpc(send(f.main, '主话题'));
  await phone.next();
  assert.deepEqual(f.requests[2].body.messages.slice(1).map(m => m.content), ['主话题']);
  assert.ok(!JSON.stringify([first, phone.events, choice, older, page]).includes(secret));
  await f.restart();
  f.state.offline = true;
  const fresh = await f.connect(phone.binding);
  assert.equal((await fresh.rpc(receipt(first.requestId))).status, 'completed');
  assert.equal((await fresh.rpc(status(thread.threadId, first.requestId))).status, 'completed');
  assert.equal((await fresh.rpc(history(thread.threadId))).items.length, 4);
  assert.equal((await fresh.rpc({ method: 'bot/turn/subscribe', args: { threadId: thread.threadId, turnId: first.turnId } })).gap, true);
  assert.equal(f.requests.length, 3);
});

test('permissions, closed scopes, missing methods, unavailable models and owner quotas stop writes before dispatch', async t => {
  const f = await fixture(t, { maxDailyTurns: 1 });
  const read = await f.connect(f.bind(['bot.read']));
  await assert.rejects(read.rpc(send(f.main, '不允许')), denied);
  await assert.rejects(read.rpc({ method: 'bot/model/options' }), denied);
  await assert.rejects(read.rpc(history(botMainThreadId(f.node.botId, id()))), denied);
  await assert.rejects(f.connect(f.bind(), ['bot/thread/list', 'personal/operation/get']), { code: 'protocol/incompatible' });
  const phone = await f.connect();
  await phone.rpc(write('bot/model/set', { model: 'probe/second' }));
  f.state.catalog = ['probe/text'];
  const blocked = send(f.main, '请勿切换');
  await assert.rejects(phone.rpc(blocked), { code: 'turn/model-not-allowed' });
  assert.equal((await phone.rpc(receipt(blocked.operationId))).status, 'not_dispatched');
  assert.equal((await phone.rpc(status(f.main, blocked.operationId))).status, 'not_dispatched');
  assert.equal((await phone.rpc({ method: 'bot/model/options' })).selectedModel, null);
  assert.equal(f.requests.length, 0);
  await phone.rpc(write('bot/model/set', { model: 'probe/text' }));
  await assert.rejects(phone.rpc(write('bot/model/set', { model: 'probe/text', reasoningEffort: 'low' })), { code: 'capability/unavailable' });
  const first = await phone.rpc(send(f.main, '好'));
  await phone.next();
  await assert.rejects(read.rpc(status(f.main, first.requestId)), denied);
  await assert.rejects(read.rpc({ method: 'bot/turn/subscribe', args: { threadId: f.main, turnId: first.turnId } }), denied);
  assert.equal((await read.rpc(history(f.main))).items.length, 2);
  await assert.rejects((await f.connect()).rpc(send(f.main, '超额')), { code: 'quota/exceeded' });
  assert.equal(f.requests.length, 1);
  f.config.policyRev++;
  await assert.rejects(phone.rpc(history(f.main)), denied);
  await assert.rejects(f.connect(phone.binding), denied);
});

test('B02 another phone changing models after preview cannot redirect a pending send', async t => {
  const f = await fixture(t, { maxDailyTurns: 1 });
  const preview = await f.connect(), chat = await f.connect(f.bind(['bot.read', 'bot.chat'])), other = await f.connect();
  const options = { method: 'bot/model/options' };
  assert.equal((await preview.rpc(options)).selectedModel, 'probe/text');
  await other.rpc(write('bot/model/set', { model: 'probe/second' }));
  for (const phone of [preview, chat]) {
    const stale = send(f.main, '不要改投');
    await assert.rejects(phone.rpc(stale), { code: 'turn/model-not-allowed' });
    assert.equal((await phone.rpc(status(f.main, stale.operationId))).status, 'not_dispatched');
    assert.equal((await phone.rpc(stale)).status, 'not_dispatched');
  }
  assert.deepEqual((await preview.rpc(history(f.main))).items, []);
  assert.equal(f.requests.length, 0);
  await assert.rejects(chat.rpc(options), denied);
  assert.equal((await preview.rpc(options)).selectedModel, 'probe/second');
  await preview.rpc(send(f.main, '明确的新请求'));
  assert.equal((await preview.next()).status, 'completed');
  assert.deepEqual(f.requests.map(r => [r.body.model, r.body.messages.at(-1).content]), [['second', '明确的新请求']]);
});

test('B02 chat-only reconnect uses the current preference, a change during preflight still stops the old turn', async t => {
  const f = await fixture(t, { maxDailyTurns: 1 });
  const chat = await f.connect(f.bind(['bot.read', 'bot.chat'])), other = await f.connect();
  const models = f.node.models.bind(f.node), entered = Promise.withResolvers(), resume = Promise.withResolvers();
  f.node.models = async rev => {
    f.node.models = models;
    entered.resolve();
    await resume.promise;
    return models(rev);
  };
  const stale = send(f.main, '等待目录');
  const rejected = assert.rejects(chat.rpc(stale), { code: 'turn/model-not-allowed' });
  await entered.promise;
  try { await other.rpc(write('bot/model/set', { model: 'probe/second' })); }
  finally { resume.resolve(); }
  await rejected;
  assert.equal((await chat.rpc(status(f.main, stale.operationId))).status, 'not_dispatched');
  chat.close();
  const next = await f.connect(chat.binding);
  await assert.rejects(next.rpc({ method: 'bot/model/options' }), denied);
  assert.equal((await next.rpc(stale)).status, 'not_dispatched');
  assert.equal(f.requests.length, 0);
  await next.rpc(send(f.main, '重连后新发'));
  assert.equal((await next.next()).status, 'completed');
  assert.deepEqual(f.requests.map(r => [r.body.model, r.body.messages.at(-1).content]), [['second', '重连后新发']]);
});

test('a disconnected sender can reconnect and subscribe in order without repeating the model call', async t => {
  const f = await fixture(t), phone = await f.connect();
  f.pause();
  const ack = await phone.rpc(send(f.main, '仅一次'));
  await phone.next('delta');
  await assert.rejects(phone.rpc(send(f.main, '并发')), { code: 'rate/limited' });
  phone.close();
  const next = await f.connect(phone.binding);
  const sub = await next.rpc({ method: 'bot/turn/subscribe', args: { threadId: f.main, turnId: ack.turnId, afterSeq: 0 } });
  assert.equal(sub.replayed, 1);
  assert.equal(sub.active, true);
  f.state.resume();
  assert.equal((await next.next()).status, 'completed');
  assert.deepEqual(next.events.map(e => e.seq), [1, 2, 3]);
  assert.equal((await next.rpc(receipt(ack.requestId))).status, 'completed');
  assert.equal(phone.events.length, 1);
  assert.equal(f.requests.length, 1);
});

for (const size of [256, 260]) test(`B03 App reconnect after ${size} deltas reads the committed pair once the original turn finishes`, { timeout: 30000 }, async t => {
  const { PersonalBot } = await import('../../../apps/mobile/src/personal/bot/bot.ts');
  const f = await fixture(t), first = await f.connect();
  let journal = null, writes = 0;
  const early = Promise.withResolvers();
  const subscriptions = [], lookups = [];
  const app = phone => {
    const bot = new PersonalBot({
      connectionId: id(), binding: { ...phone.binding, keyRef: 'test', kind: 'bot', targetId: f.node.nodeId },
      context: { kind: 'bot', targetId: f.node.nodeId, ownerRef: f.node.ownerId, botId: f.node.botId, activeThreadId: f.main,
        definitionRev: 1, policyRev: 1, features: { turnStatus: true, threadsSummary: true, modelOptions: true, recentHistory: true },
        limits: { maxFrameBytes: 65536 } },
      native: { randomBytes: async n => id(n), personalStorageGet: async () => journal,
        personalStorageSet: async (_ref, _key, value) => { journal = value; } },
      check() {}, supports: () => true,
      async dispatch(req) { writes++; assert.ok(journal.includes(req.operationId)); return phone.rpc(req); },
      async read(method, args) {
        const value = await phone.rpc({ method, args });
        if (method === 'bot/turn/subscribe') {
          subscriptions.push(value);
          // Delay only the receipt, so the full real replay reaches the phone before it.
          if (size === 256) await early.promise;
        }
        if (method === 'bot/turn/status') lookups.push([args.threadId, args.requestId, value.status]);
        return value;
      },
    });
    phone.onFrame(frame => {
      if (phone === first || size !== 256) return bot.receive(frame);
      try { bot.receive(frame); } catch (error) { early.reject(error); throw error; }
      if (frame.seq === size) early.resolve();
    });
    return bot;
  };
  f.pause();
  f.state.burst = size - 1;
  const full = Promise.withResolvers(), initial = app(first);
  first.onFrame(frame => { if (frame.seq === size) full.resolve(); });
  await initial.load();
  const row = await initial.send('原问题');
  await full.promise;
  initial.dispose();
  first.close();
  const second = await f.connect(first.binding), restored = app(second);
  await restored.load();
  const gap = size > 256;
  assert.deepEqual(subscriptions, [{ subscribed: true, turnId: row.resultId, active: true, lastSeq: size, gap, replayed: gap ? 0 : size }]);
  const prefix = `回${'片'.repeat(size - 1)}`;
  if (gap) assert.equal(restored.getSnapshot().stream, null);
  else {
    assert.equal(restored.getSnapshot().stream.seq, size);
    assert.equal(restored.getSnapshot().stream.text, prefix);
  }
  assert.equal(restored.pendingCount(), 1);
  assert.deepEqual(restored.getSnapshot().messages, []);
  const complete = Promise.withResolvers();
  restored.subscribe(() => { if (restored.getSnapshot().messages.length === 2) complete.resolve(); });
  f.state.resume();
  await complete.promise;
  const expected = gap ? ['running', 'running', 'completed'] : ['running'];
  assert.deepEqual(lookups, expected.map(status => [f.main, row.operationId, status]));
  assert.deepEqual(restored.getSnapshot().messages.map(m => [m.role, m.text]), [['user', '原问题'], ['assistant', `${prefix}复`]]);
  assert.equal(restored.pendingCount(), 0);
  assert.equal(f.requests.length, 1);
  assert.equal(writes, 1);
  assert.doesNotMatch(journal, /原问题|片/);
  restored.dispose();
  second.close();
});

test('revoking the binding during model resolution or streaming prevents new effects and late publication', async t => {
  const f = await fixture(t), phone = await f.connect();
  const revoked = Promise.withResolvers();
  f.state.onResolve = () => { f.node.keys.store.revoke(phone.binding.bindingId, 1); revoked.resolve(); };
  await phone.rpc(send(f.main, '不应投递'));
  await revoked.promise;
  f.state.onResolve = undefined;
  await f.restart();
  assert.equal(f.requests.length, 0);
  assert.deepEqual(phone.events, []);
  const other = await f.connect();
  f.pause();
  await other.rpc(send(f.main, '不应发布后续内容'));
  await other.next('delta');
  f.node.keys.store.revoke(other.binding.bindingId, 1);
  f.state.resume();
  await f.restart();
  assert.deepEqual(other.events.map(frame => frame.delta), ['回']);
  assert.deepEqual((await (await f.connect()).rpc(history(f.main))).items, []);
});

test('no retries, redirects, tool calls, raw provider errors or success on a truncated stream', async t => {
  const f = await fixture(t), phone = await f.connect();
  const logs = [];
  t.mock.method(console, 'error', (...messages) => logs.push(format(...messages)));
  for (const mode of ['redirect', 'redirect308', 'error', 'tools', 'drop', 'length', 'echo']) {
    f.state.mode = mode;
    const before = f.requests.length;
    const ack = await phone.rpc(send(f.main, mode));
    const frame = await phone.next();
    assert.ok(['unknown', 'failed', 'incomplete'].includes(frame.status), mode);
    assert.equal((await phone.rpc(receipt(ack.requestId))).status, frame.status);
    assert.equal(f.requests.length, before + 1);
    assert.equal(frame.text, undefined);
  }
  assert.deepEqual((await phone.rpc(history(f.main))).items, []);
  f.state.mode = 'estimate';
  await phone.rpc(send(f.main, '估计'));
  const terminal = await phone.next();
  assert.equal(terminal.status, 'completed');
  assert.equal(terminal.usage, undefined);
  assert.ok(!JSON.stringify([phone.events, logs]).includes(secret.slice(0, -1)));
});

test('shutdown interrupts a stalled provider, preserves unknown and never retries after restart', { timeout: 15000 }, async t => {
  const f = await fixture(t), phone = await f.connect();
  f.pause();
  const ack = await phone.rpc(send(f.main, '尚未完成'));
  await phone.next('delta');
  await f.restart();
  const next = await f.connect(phone.binding);
  assert.equal((await next.rpc(status(f.main, ack.requestId))).status, 'unknown');
  assert.equal((await next.rpc(receipt(ack.requestId))).status, 'unknown');
  assert.deepEqual((await next.rpc(history(f.main))).items, []);
  assert.equal(f.requests.length, 1);
});

test('a catalog shrink after preflight records not_dispatched without consuming quota or choosing an alternative', async t => {
  const f = await fixture(t, { maxDailyTurns: 1 }), phone = await f.connect();
  f.state.onResolve = () => { f.state.catalog = ['probe/second']; };
  const ack = await phone.rpc(send(f.main, '检查目录'));
  const terminal = await phone.next();
  assert.equal(terminal.status, 'unknown');
  assert.equal((await phone.rpc(status(f.main, ack.requestId))).status, 'not_dispatched');
  assert.equal((await phone.rpc(receipt(ack.requestId))).status, 'not_dispatched');
  assert.equal(f.requests.length, 0);
  f.state.onResolve = undefined;
  f.state.catalog = ['probe/text'];
  await phone.rpc(send(f.main, '新请求'));
  assert.equal((await phone.next()).status, 'completed');
  assert.equal(f.requests.length, 1);
});

test('a lost receipt heals after restart only from both committed messages, and a missing message blocks success', async t => {
  const f = await fixture(t), phone = await f.connect();
  f.state.loseReceipt = true;
  const ack = await phone.rpc(send(f.main, '核实账本'));
  const terminal = await phone.next();
  assert.equal(terminal.status, 'completed');
  assert.equal(f.node.keys.store.lookup(phone.binding.bindingId, 1, ack.requestId).status, 'running');
  f.state.loseReceipt = false;
  await f.restart();
  const next = await f.connect(phone.binding);
  assert.equal((await next.rpc(receipt(ack.requestId))).status, 'completed');
  assert.equal((await next.rpc(status(f.main, ack.requestId))).status, 'completed');
  assert.equal(f.requests.length, 1);
  const db = new DatabaseSync(join(f.node.dataDir, 'mastra.sqlite'));
  try { assert.equal(db.prepare('DELETE FROM mastra_messages WHERE id=?').run(terminal.assistantMessageId).changes, 1); }
  finally { db.close(); }
  for (const req of [status(f.main, ack.requestId), receipt(ack.requestId), history(f.main)]) {
    await assert.rejects(next.rpc(req), { code: 'storage/unavailable' });
  }
  assert.equal(f.requests.length, 1);
});
}

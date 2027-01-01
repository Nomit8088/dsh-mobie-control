import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_TOOL_TRACE_MAX_EVENTS, parseBotToolTraceResult } from '@dsh-mobile/protocol';
import { TurnTrace } from '../lib/engine/turn-trace.js';
import { normalizeDetailedUsage } from '../lib/engine/turn-usage.js';
import { baseline, calendar, discover, hostId } from './cet090-fixture.mjs';

const question = '帮我查一下客户会议最终时间';
const lookup = [discover, { query: '查询日历' }];
const send = ['bot_dsh_dispatch', { action: 'send_to_session', hostId, sessionId: 's', instruction: '修复首页' }];

function collect(h) {
  const traces = [];
  h.turnOptions.onToolTrace = (id, snapshot) => traces.push({ id, snapshot });
  return result => {
    assert.equal(traces.length, 1);
    const [{ id, snapshot }] = traces;
    traces.length = 0;
    assert.equal(id, result.terminal.turnId);
    assert.deepEqual(parseBotToolTraceResult(snapshot), snapshot);
    assert.equal(snapshot.modelRequests, result.calls.length);
    assert.doesNotMatch(JSON.stringify(snapshot), /mcp_|bot_|Agenda|SYNTHETIC|修复首页|PARAM_MARK|toolCallId/);
    assert.doesNotMatch(JSON.stringify([result.events, result.calls, result.observation]), /toolTrace|"modelRequests"|"cachedInputTokens"/);
    return snapshot;
  };
}

test('旧动态仅定义、发现、发现后读、直读的实际业务计数与原步骤一致', async t => {
  const h = await baseline(t), capture = collect(h);
  for (const [text, plan, discoveries, business] of [
    [question, [], 0, 0], [question, [[lookup]], 1, 0],
    [question, [[lookup], [calendar('PARAM_MARK')]], 1, 1], ['查询日历', [[calendar('PARAM_MARK')]], 0, 1],
  ]) {
    const thread = h.fresh(), r = await h.run(thread, text, plan), trace = capture(r);
    assert.equal(r.terminal.status, 'completed');
    assert.deepEqual([trace.discoveries, trace.businessCalls], [discoveries, business]);
    assert.deepEqual([trace.inputTokens, trace.outputTokens], [5 * r.calls.length, 5 * r.calls.length]);
    assert.equal(trace.events.filter(e => e.kind === 'read' && e.label === '日历查询' && e.status === 'ok').length, business);
    assert.equal(r.effects.filter(e => e.kind === 'read').length, business);
    assert.ok(!r.events.some(e => e.toolName === discover));
    assert.equal(h.records(thread).operations.flatMap(op => op.steps).length, business);
  }
});

test('静态无权、参数不符与动态加载后的真实失败分别计数', async t => {
  const h = await baseline(t, { dynamic: false }), capture = collect(h);
  const invalid = await h.run(h.fresh(), '查询日历', [[['bot_google_workspace', { service: 'calendar', action: 'read' }]]]);
  assert.equal(capture(invalid).businessCalls, 0);
  h.state.granted = false;
  const denied = await h.run(h.fresh(), '查询日历', [[calendar('PARAM_MARK')]]);
  assert.equal(capture(denied).businessCalls, 0);
  assert.deepEqual(h.trace.actions('read'), []);
  const m = await baseline(t), loaded = collect(m);
  m.state.timeout = true;
  const r = await m.run(m.fresh(), question, [[[discover, { query: '查 Agenda 会议' }]], [['mcp_demo_0', {}]]]);
  const trace = loaded(r);
  assert.deepEqual(m.trace.actions('read'), ['mcp0']);
  assert.deepEqual(trace.events.filter(e => e.kind === 'read').map(e => [e.label, e.status]), [['服务查询', 'failed']]);
});

test('拒绝不计业务，批准只计原操作，出站后丢回执保持未知', async t => {
  const h = await baseline(t), capture = collect(h);
  for (const outcome of ['declined', 'ok', 'unknown']) {
    h.state.lost = outcome === 'unknown';
    const thread = h.fresh();
    const r = await h.run(thread, '帮我修复首页代码', [[send]], { approve: outcome !== 'declined' });
    assert.equal(r.confirmations.length, 1);
    const trace = capture(r);
    assert.equal(trace.businessCalls, r.effects.filter(e => e.kind === 'execute').length);
    assert.deepEqual(trace.events.filter(e => e.kind === 'write').map(e => [e.label, e.status]),
      outcome === 'declined' ? [] : [['电脑操作', outcome]]);
    assert.ok(h.records(thread).operations.some(op => op.steps.length));
  }
});

test('先交付快照再发终帧，观察失败不影响原回合，重放不刷新快照', async t => {
  const h = await baseline(t), thread = h.fresh(), order = [];
  const input = { ...h.turnOptions, threadId: thread, scope: h.scope(thread), text: '你好', turnId: 'turn_trace',
    requestId: 'request_trace', signal: new AbortController().signal,
    onToolTrace(id, value) { order.push([id, value.modelRequests]); throw Error('ignored'); } };
  for (let i = 0; i < 2; i++) {
    for await (const event of h.engine.sendTurnStream(input)) if (event.type === 'terminal') order.push(event.status);
  }
  assert.deepEqual(order, [['turn_trace', 1], 'completed', 'completed']);
  assert.equal(h.model.calls.length, 1);
});

test('私聊建议保留原按钮，隐藏模型内部推理和建议工具', async t => {
  const h = await baseline(t, { dynamic: false }), thread = h.fresh();
  h.turnOptions.threadSuggest = true;
  for (let i = 0; i < 3; i++) await h.run(thread, `前文${i}`);
  const capture = collect(h), original = h.model.doStream;
  h.model.doStream = async options => {
    const result = await original(options);
    result.stream = result.stream.pipeThrough(new TransformStream({ transform(chunk, controller) {
      if (chunk.type === 'text-start') {
        controller.enqueue({ type: 'reasoning-start', id: 'reason' });
        controller.enqueue({ type: 'reasoning-delta', id: 'reason', delta: 'INTERNAL_REASON_MARK' });
        controller.enqueue({ type: 'reasoning-end', id: 'reason' });
      }
      controller.enqueue(chunk);
    } }));
    return result;
  };
  const r = await h.run(thread, '换个话题，周末去哪玩', [[['bot_thread_suggest_new', { title: '周末旅行' }]]]);
  assert.equal(r.terminal.threadSuggestion?.title, '周末旅行');
  assert.equal(capture(r).businessCalls, 0);
  assert.doesNotMatch(JSON.stringify([r.events, h.records(thread)]), /INTERNAL_REASON_MARK|bot_thread_suggest_new/);
  assert.equal(h.records(thread).operations.flatMap(op => op.steps).length, 0);
});

test('没有私聊记录或处于受限空间时不交付详情', async t => {
  for (const spaces of [false, true]) {
    const h = await baseline(t, { spaces, privateRecords: spaces });
    let count = 0;
    h.turnOptions.onToolTrace = () => { count++; };
    const r = await h.run(spaces ? h.f.devThread.threadId : h.fresh(), '你好');
    assert.equal(r.terminal.status, 'completed');
    assert.equal(count, 0);
  }
});

test('前 64 个事件保序，截断不减总数，移除与失败按实际顺序保留', () => {
  const trace = new TurnTrace(() => 20, 10, new AbortController().signal);
  trace.request({ bot_work_read: {} });
  const first = trace.begin('工作查询');
  trace.begin('邮件查询')('failed');
  first('ok');
  trace.request({});
  for (let i = 0; i < 70; i++) trace.begin('服务查询')('ok');
  const snapshot = trace.snapshot(false);
  assert.deepEqual(parseBotToolTraceResult(snapshot), snapshot);
  assert.equal(snapshot.businessCalls, 72);
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.events.length, BOT_TOOL_TRACE_MAX_EVENTS);
  assert.deepEqual(snapshot.events.slice(0, 4).map(e => [e.step, e.kind, e.status]),
    [[1, 'add', undefined], [1, 'read', 'ok'], [1, 'read', 'failed'], [2, 'remove', undefined]]);
});

test('未返回用量、部分用量、缓存命中和真实零值分别处理', () => {
  for (const [raw, expected] of [[undefined, {}], [{ totalTokens: 8 }, {}], [{ inputTokens: 7 }, { inputTokens: 7 }],
    [{ outputTokens: 4 }, { outputTokens: 4 }], [{ inputTokens: 3, outputTokens: 0, cachedInputTokens: 1 },
      { inputTokens: 3, outputTokens: 0, cachedInputTokens: 1 }]]) {
    const trace = new TurnTrace(Date.now, Date.now(), new AbortController().signal);
    trace.request({});
    trace.usage(raw, normalizeDetailedUsage(raw));
    const snapshot = trace.snapshot(false);
    assert.deepEqual(Object.fromEntries(Object.entries(snapshot).filter(([key]) => key.endsWith('Tokens'))), expected);
  }
});

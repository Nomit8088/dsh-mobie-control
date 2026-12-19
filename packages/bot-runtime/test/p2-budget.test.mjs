import assert from 'node:assert/strict';
import test from 'node:test';
import { contextCacheKey, selectContextHistory, selectContextMemories } from '../lib/engine/context-budget.js';

const message = (id, role, text, parts) => ({ id, role, text, createdAt: 1, ...(parts && { content: { parts } }) });
const budget = { windowTokens: 8000, fixedTokens: 500, outputTokens: 1000, toolResultTokens: 500 };
const select = (messages, options = {}) => selectContextHistory({ ...budget, messages, query: '继续', ...options });
const parts = (type, toolCallId) => [{ type, toolCallId, ...(type === 'tool-result' ? { output: 'evidence' } : {}) }];
const pair = [message('q', 'user', '查版本'), message('c', 'assistant', '', parts('tool-call', 'one')),
  message('r', 'tool', '', parts('tool-result', 'one')), message('a', 'assistant', '查到 3.1')];

test('T27 dinner drops technical detail but retains scoped dietary preferences, restrictions and later exact decision', () => {
  const decision = '决定采用协议 v3.14，灰度比例 17%。';
  const restriction = '未经批准不得发布。';
  const messages = [message('first', 'user', decision), message('rule', 'user', restriction),
    ...Array.from({ length: 160 }, (_, i) => message(`p${i}`, 'user', '分析数据库索引 ' + i))];
  const original = structuredClone(messages);
  const dinner = select(messages, { query: '今天晚餐吃什么？', maxMessages: 20 });
  assert.equal(dinner.overflow, false);
  assert.equal(dinner.keptIds.size, 0);
  assert.ok(dinner.summary.includes(restriction));
  assert.doesNotMatch(dinner.summary, /索引|协议/);
  const quote = select(messages, { query: '引用早先决定的原话', maxMessages: 20 });
  assert.ok(quote.summary.includes(decision));
  assert.match(quote.summary, /first/);
  assert.deepEqual(messages, original);
  const revoked = select(messages.slice(1), { query: '引用早先决定的原话', maxMessages: 20 });
  assert.doesNotMatch(revoked.summary, /3\.14|first/);
  const memories = [{ memoryId: 'z', category: 'project', content: '数据库索引', pinned: true },
    { memoryId: 'a', category: 'preference', content: '我对花生过敏' }, { memoryId: 'b', category: 'rule', content: '必须先确认' }];
  const chosen = selectContextMemories(memories, '晚餐吃什么');
  assert.deepEqual(chosen.map(m => m.memoryId), ['a', 'b']);
  assert.deepEqual(selectContextMemories([...memories].reverse(), '晚餐吃什么'), chosen);
});

test('T27 compresses whole tool exchanges, preserving source references and rejecting orphan calls or results', () => {
  assert.deepEqual([...select(pair).keptIds], ['q', 'c', 'r', 'a']);
  const compressed = select(pair, { maxMessages: 2 });
  assert.equal(compressed.keptIds.size, 0);
  assert.match(compressed.summary, /"c"/);
  assert.match(compressed.summary, /"r"/);
  assert.doesNotMatch(compressed.summary, /evidence/);
  for (const drop of ['c', 'r']) {
    const filtered = select(pair.filter(m => m.id !== drop));
    assert.equal(filtered.keptIds.size, 0);
    assert.doesNotMatch(filtered.summary, /evidence|3\.1/);
  }
  assert.equal(select(pair, { requiredIds: new Set(['r']), availableIds: new Set(['r','a']) }).overflow, true);
  assert.equal(select(pair, { requiredIds: new Set(['unknown']) }).overflow, true);
});

test('T27 Mastra inline results count against the window and incomplete approval is never replayed', () => {
  const exchange = state => [pair[0], message('inline', 'assistant', '查到 3.1', [{ type: 'tool-invocation',
    toolInvocation: { toolCallId: 'id', state, result: 'x'.repeat(12000) } }])];
  const requiredIds = new Set(['inline']);
  assert.equal(select(exchange('approval-requested')).keptIds.size, 0);
  assert.equal(select(exchange('result')).keptIds.size, 0);
  assert.equal(select(exchange('result'), { requiredIds }).keptIds.size, 2);
  assert.equal(select(exchange('result'), { requiredIds, remainingTokens: 2600 }).overflow, true);
});

test('T27 reserves fixed inputs, output and tool results before optional history and never clips user constraints', () => {
  const constraint = '禁止' + '中'.repeat(450) + 'END';
  const messages = [message('rule', 'user', constraint)];
  for (const opts of [{ windowTokens: 2200 }, { remainingTokens: 2200 }, { fixedTokens: 7100 }, { windowTokens: NaN }]) {
    assert.equal(select(messages, opts).overflow, true);
  }
  const enough = select(messages, { remainingTokens: 3000 });
  assert.equal(enough.overflow, false);
  assert.ok(enough.keptIds.has('rule') || enough.summary.includes(constraint));
  assert.ok(enough.estimatedTokens <= 1000);
});

test('T27 prefix isolation includes scope, authority, model and schema set without retaining prompts', () => {
  const context = { accountId: 'acct', nodeId: 'node', botId: 'bot', spaceId: 'space', threadId: 'thread',
    permissionVersion: 'v1', model: 'model', tools: ['list', 'read'] };
  const key = contextCacheKey(context);
  assert.equal(key, contextCacheKey({ ...context, tools: ['read', 'list'] }));
  assert.doesNotMatch(key, /acct|node|space|thread|read/);
  for (const field of Object.keys(context)) {
    assert.notEqual(key, contextCacheKey({ ...context, [field]: field === 'tools' ? ['list'] : 'changed' }));
  }
});

test('T27 reserves all constraints before retaining optional replies, and honors explicit topic resets', () => {
  const messages = [message('x', 'user', '必须先问我' + '甲'.repeat(55)), message('y', 'assistant', '已知'),
    message('z', 'user', '不得上传'), message('u', 'assistant', '乙'.repeat(82))];
  const result = select(messages, { windowTokens: 2170 });
  assert.equal(result.overflow, false);
  assert.ok(result.keptIds.has('x') || result.summary.includes(messages[0].text));
  assert.ok(result.keptIds.has('z') || result.summary.includes(messages[2].text));
  const newTopic = select(pair, { query: '换个话题，推荐几首钢琴曲' });
  assert.equal(newTopic.keptIds.size, 0);
  assert.equal(newTopic.summary, '');
});

test('T27 parallel tools require a distinct result per call and cannot straddle a user turn', () => {
  const calls = message('calls', 'assistant', '', [...parts('tool-call', 'one'), ...parts('tool-call', 'two')]);
  const second = message('second', 'tool', '', parts('tool-result', 'two'));
  assert.equal(select([pair[0], calls, second, pair[2]]).keptIds.size, 4);
  assert.equal(select([pair[0], calls, pair[2], pair[2]]).keptIds.size, 0);
  assert.equal(select([pair[0], calls, pair[2], message('later', 'user', '继续'), second]).keptIds.size, 0);
});

test('T27 a single constraint in a long technical post keeps its complete sentence and source on topic switch', () => {
  const rule = '必须先向我确认，任何情况下都不得上传。';
  const text = '数据库索引设计。'.repeat(1200) + rule + '下一阶段的表结构。'.repeat(500);
  const result = select([message('source42', 'user', text)], { query: '晚餐吃什么', windowTokens: 2250 });
  assert.equal(result.overflow, false);
  assert.equal(result.keptIds.size, 0);
  assert.ok(result.summary.includes(rule));
  assert.match(result.summary, /source42/);
  assert.doesNotMatch(result.summary, /数据库|表结构/);
});

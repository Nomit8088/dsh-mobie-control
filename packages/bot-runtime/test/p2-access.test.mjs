import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersonalAgentTools } from '../lib/capabilities/memory.js';
import { createContextAccess, projectGroupContext } from '../lib/engine/context-access.js';
import { formatGroupPromptContext } from '../lib/engine/prompt-builder.js';
import { createTwoSpaceFixture, IDS } from './p7-fixture.mjs';

const { accountId, botId } = IDS;
const entry = (id, role, text, parts = [{ type: 'text', text }]) => ({ id, role, text, content: { parts }, createdAt: 100 });
const invoke = (toolName, result) => ({ type: 'tool-invocation', toolInvocation: { toolName, state: 'result', result } });

for (const routed of [false, true]) {
  test(`T13/T18/T27 ${routed ? 'space' : 'legacy'} tools project only verified history and memory, never mutate storage`, async t => {
    const fixture = createTwoSpaceFixture();
    t.after(() => fixture.close());
    const { ledger, devThread: { threadId } } = fixture;
    const memory = ledger.spaceMemory;
    const view = fixture.view(IDS.dev);
    const save = input => routed ? memory.saveSpace(view, input).item : ledger.memories.upsert({ ...input, accountId, botId, scope: 'bot' }).item;
    const owner = save({ content: 'topic 用户偏好短答', actor: 'user' });
    const auto = save({ content: 'topic 我对花生过敏', source: 'auto', actor: 'ai' });
    const direct = save({ content: 'topic 以后请用中文回答', source: 'tool', actor: 'ai' });
    const stale = save({ content: 'topic stale private host', source: 'tool', actor: 'ai' });
    const messages = [entry('user', 'user', '🙂'.repeat(600) + 'topic DSH 和 GitHub 是什么'), entry('qa', 'assistant', 'topic DSH 是一种工具'),
      entry('ask', 'user', 'topic 查一下'), entry('call', 'assistant', '', [invoke('bot_read', { secret: true })]),
      entry('answer', 'assistant', 'topic stale private receipt'), entry('write', 'assistant', '', [invoke('bot_memory_save', { saved: true, item: stale })]),
      entry('pref', 'user', '请用中文回答'), entry('save', 'assistant', '', [invoke('bot_memory_save', { saved: true, item: direct })])];
    const rows = messages.map(m => ({ messageId: m.id, role: m.role, content: m.text, createdAt: m.createdAt }));
    ledger.threads.indexHistoryMessages(botId, accountId, threadId, rows, Date.now(), routed ? { spaceId: IDS.dev, contextId: threadId } : undefined);
    const access = createContextAccess(messages, threadId, routed ? { memory, accountId } : undefined);
    let checks = 0;
    const tools = createPersonalAgentTools({ scope: { accountId, botId }, threadId, contextAccess: access,
      memoryStore: ledger.memories, threadStore: ledger.threads, memoryEnabled: true, inheritAccountMemory: true, unattended: true,
      space: routed ? { memory, route: { contextId: threadId, spaceId: IDS.dev, grant: { check() { checks++; } } } } : undefined });
    const { matches } = await tools.bot_history_search.execute({ query: 'topic' });
    assert.deepEqual(matches.map(m => m.messageId).sort(), ['ask', 'qa', 'user']);
    const excerpt = matches.find(m => m.messageId === 'user').excerpt;
    assert.ok(excerpt.length <= 600 && excerpt.isWellFormed() && excerpt.endsWith('topic DSH 和 GitHub 是什么'));
    assert.equal(access.history({ ...rows[1], threadId, content: 'tampered' }), false);
    assert.equal(access.history({ ...rows[1], threadId: 'other' }), false);
    const { items } = await tools.bot_memory_search.execute({ query: 'topic' });
    assert.deepEqual(items.map(m => m.memoryId).sort(), [owner, auto, direct].map(m => m.memoryId).sort());
    assert.equal(access.memory({ ...direct, tags: ['changed'] }), false);
    assert.equal(createContextAccess([], threadId).memory(direct), false);
    assert.equal(ledger.threads.getIndexedMessage(botId, accountId, 'answer').content, 'topic stale private receipt');
    assert.ok(routed ? memory.getVisible(view, 'space', stale.memoryId) : ledger.memories.getById('bot', accountId, stale.memoryId, botId));
    if (routed) assert.equal(checks, 4);
  });
}

test('T13/T14 group projection checks original receipts, chain replies and durable provenance while preserving owner text', () => {
  const message = (messageId, senderKind, text, extra) => ({ groupId: 'g', messageId, senderKind, senderName: 'speaker', text, ...extra });
  const store = { getMessage: (_group, id) => id === 'stale' ? { metadata: { dshDispatches: [{ hostId: 'secret' }] } } : null };
  const group = { groupId: 'g', visibilityMode: 'single_account', members: [], memories: [], summary: 'secret old mixed summary', messages: [
    message('a', 'account', 'DSH 是什么'), message('qa', 'bot', '普通技术回答'), message('stale', 'bot', 'secret host', { chainId: 'chain' }),
    message('reply', 'bot', 'secret downstream', { chainId: 'chain' }), message('tool', 'bot', 'secret tool', { turnId: 't' }),
    message('owner', 'account', '保留我的原文', { chainId: 'chain' }), message('mail', 'bot', 'secret mail', { metadata: { sources: [{ kind: 'mail' }] } }),
  ] };
  const original = structuredClone(group);
  store.isPlainReply = id => id === 'qa';
  const prompt = formatGroupPromptContext(projectGroupContext(group, store));
  assert.doesNotMatch(prompt, /secret/);
  assert.match(prompt, /普通技术回答/);
  assert.match(prompt, /保留我的原文/);
  assert.match(prompt, /DSH 是什么/);
  assert.deepEqual(group, original);
});

test('T18 model-facing update receipt never restores hidden slot keys or tags', async t => {
  const fixture = createTwoSpaceFixture();
  t.after(() => fixture.close());
  const memoryStore = fixture.ledger.memories;
  const stale = memoryStore.upsert({ accountId, botId, scope: 'bot', actor: 'ai', source: 'tool',
    content: 'hidden project', key: 'hidden_key', tags: ['hidden tag'] }).item;
  const tools = createPersonalAgentTools({ scope: { accountId, botId }, threadId: 'topic', memoryStore,
    memoryEnabled: true, inheritAccountMemory: true, unattended: false, now: Date.now, eventCollector: { record() {} } });
  const result = await tools.bot_memory_update.execute({ scope: 'bot', memoryId: stale.memoryId, content: 'plain replacement' });
  assert.equal(result.updated, true);
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
  assert.equal(memoryStore.getById('bot', accountId, stale.memoryId, botId).key, 'hidden_key');
});

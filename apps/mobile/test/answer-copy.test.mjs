import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fullAnswers } from '../src/chat/answer-copy.ts';

const reply = (text, turn) => ({ kind: 'item', item: { kind: 'assistant', text, id: text, turn } });
test('copy joins only answer prose across tools, dates and notices, respecting adjacent turns', () => {
  const rows = [reply('末段', 5), { kind: 'tool-group' }, { kind: 'date' },
    { kind: 'item', item: { kind: 'notice', text: '压缩' } }, reply('开头', 5), reply('另一轮', 4)];
  assert.deepEqual([...fullAnswers(rows)], [['末段', '开头\n\n末段'], ['另一轮', '另一轮']]);
});
test('legacy answers stop at fork and user boundaries and exclude transient text', () => {
  const rows = [{ kind: 'streaming', text: '尚未落盘' }, reply('三'), { ...reply('二'), forkPoint: { atSeq: 5 } },
    { kind: 'item', item: { kind: 'user', text: '问题' } }, reply('一')];
  assert.deepEqual([...fullAnswers(rows)], [['三', '三'], ['二', '二'], ['一', '一']]);
});

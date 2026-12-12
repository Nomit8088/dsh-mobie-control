import assert from 'node:assert/strict';
import test from 'node:test';
import { cardOffset, incomingMessage, turnSummary } from '../src/ui/codex/chat-feedback.ts';

const edge = { scope: 'a', ready: true, latest: 'message-2', streaming: false };
const next = { ...edge, latest: 'message-3' };
test('animate only a newly appended message in the same live chat', () => {
  assert.equal(incomingMessage(edge, next), next.latest);
  assert.equal(incomingMessage({ ...edge, latest: undefined }, next), next.latest);
  assert.equal(incomingMessage(edge, { ...edge }), undefined);
  assert.equal(incomingMessage(edge, { ...next, scope: 'b' }), undefined);
  assert.equal(incomingMessage({ ...edge, ready: false }, next), undefined);
  assert.equal(incomingMessage(edge, { ...next, ready: false }), undefined);
});
test('stream deltas and settlement never replay the whole bubble', () => {
  const stream = { ...edge, streaming: true };
  assert.equal(incomingMessage(stream, stream), undefined);
  assert.equal(incomingMessage(stream, next), undefined);
});
test('inverted pending header scrolls to the top of an oversized card and clamps short stacks', () => {
  assert.equal(cardOffset(1200, 240, 500), 476);
  assert.equal(cardOffset(1200, 1050, 500), 0);
  assert.equal(cardOffset(200, 0, 500), 0);
});
const chat = {
  turnBoundary: { seq: 25, running: false, reason: { kind: 'completed' } },
  items: [
    { seq: 2, kind: 'tool', status: 'done' },
    { seq: 10, kind: 'deliverable', files: [{}] },
    { seq: 15, kind: 'tool', status: 'done' },
    { seq: 17, kind: 'tool', status: 'error' },
    { seq: 19, kind: 'tool', status: 'running' },
    { seq: 21, kind: 'deliverable', files: [{}, {}] },
  ],
};
test('real tool and deliverable counts stay inside the observed boundary', () => {
  assert.equal(turnSummary(chat, 12), '本轮已完成 · 工具完成 1 次 · 工具出错 1 次 · 1 项工具结果待确认 · 交付 2 个文件');
  assert.equal(turnSummary(chat, 22), undefined);
  assert.equal(turnSummary(chat, undefined), undefined);
  assert.equal(turnSummary({ ...chat, items: [...chat.items, { seq: 26, kind: 'user' }] }, 12), undefined);
});
test('unknown, stale and streaming turns never report success', () => {
  for (const turnBoundary of [undefined, { running: true, seq: 25 }, { seq: 25, reason: { kind: 'unknown' } }]) {
    assert.equal(turnSummary({ ...chat, turnBoundary }, 12), undefined);
  }
  assert.equal(turnSummary({ ...chat, streaming: {} }, 12), undefined);
  for (const [kind, label] of [['error', '本轮失败'], ['aborted', '本轮已停止'], ['max-tokens', '本轮未完成'], ['blocked', '本轮受阻']]) {
    assert.ok(turnSummary({ ...chat, turnBoundary: { seq: 25, running: false, reason: { kind } } }, 12).startsWith(label));
  }
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { parseBotWorkEntryArgs, parseBotWorkEntryResult, parseDshObserveReply, parseDshWorkObserveReply,
  parseDshWorkObserveRequest, isDshWorkPendingList } from '../lib/index.js';

const threadId = 'main:bot:account', schemaVersion = 1;
const entryRef = `we_${randomUUID()}`, interactionKey = `ik_${randomUUID()}`;
const requestId = `bot_${'a'.repeat(32)}`, sessionId = 'session';
test('原入口只接受原题、临时视图和不透明入口号，拒绝动作和替换载荷', () => {
  const args = { schemaVersion, threadId, entryRef, viewRef: randomUUID() };
  assert.deepEqual(parseBotWorkEntryArgs(args), args);
  for (const patch of [{ approved: true }, { ordinal: 1 }, { threadId: 'group:a:b' }, { entryRef: `we_${'-'.repeat(36)}` },
    { interactionKey }, { viewRef: '' }, { schemaVersion: 2 }]) assert.equal(parseBotWorkEntryArgs({ ...args, ...patch }), null);
  for (const entry of [{ kind: 'session', hostId: 'host', sessionId }, { kind: 'dispatch', threadId, confirmId: 'cfm_original', revision: 1 },
    { kind: 'preview', threadId, previewId: 'pv_1', originRef: 'orig_1', revision: 1, originRevision: 1 },
    { kind: 'plan', threadId, goalId: 'g_1', itemId: 'i_1', revision: 1 }, { kind: 'workbench', hostId: 'host', sessionId, interactionKey }]) {
    assert.ok(parseBotWorkEntryResult({ schemaVersion, entry }));
    for (const patch of [{ answer: 'ok' }, { revision: 0 }, { toolCallId: 'secret' }, { decision: true }]) {
      assert.equal(parseBotWorkEntryResult({ schemaVersion, entry: { ...entry, ...patch } }), null);
    }
  }
});

test('主机原轮明细仅在新协商下接受，拒绝冲突、正文和可执行回复号', () => {
  const work = { threadId, workspaceId: 'ws', spaceId: 'space', botId: 'bot', botGrantEpoch: 1, switchRevision: 1 };
  assert.ok(parseDshWorkObserveRequest({ sessionId, requestId, work: { ...work, detail: true } }));
  assert.equal(parseDshWorkObserveRequest({ sessionId, requestId, work: { ...work, detail: false } }), null);
  const one = { kind: 'approval', revision: 2, interactionKey, createdAt: 1, expiresAt: 10 };
  const record = { requestId, revision: 1, kind: 'running', runId: 'b'.repeat(64), sourceId: 'a'.repeat(64), at: 1, pending: [one] };
  const reply = { records: [record], resetRequired: false };
  assert.ok(parseDshWorkObserveReply(reply, true));
  assert.equal(parseDshObserveReply(reply), null);
  assert.equal(parseDshWorkObserveReply(reply), null);
  assert.equal(isDshWorkPendingList([one, one]), false);
  for (const patch of [{ expiresAt: 1 }, { question: 'body' }, { answerId: 'word' }, { interactionKey: 'invalid' }]) {
    assert.equal(isDshWorkPendingList([{ ...one, ...patch }]), false);
  }
  record.kind = 'turn_end';
  assert.equal(parseDshWorkObserveReply(reply, true), null);
});

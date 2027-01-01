import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDshObserveRequest, parseDshObserveReply, parseDshWorkObserveRequest, parseDshWorkObserveReply } from '../lib/index.js';

const requestId = 'bot_' + '1'.repeat(32);
const args = { sessionId: 'session', requestId };
const work = { botId: 'bot', threadId: 'main:bot:account', spaceId: 'space', workspaceId: 'workspace', botGrantEpoch: 1, switchRevision: 0 };
const record = { requestId, runId: 'a'.repeat(64), sourceId: 'b'.repeat(64), kind: 'turn_end', revision: 7, at: 20 };
const checklist = { passed: 2, total: 2, truncated: false };
const reply = extra => ({ records: [{ ...record, ...extra }], resetRequired: false });

test('work observation parameters are opt-in, exact and cannot address a file or another tree', () => {
  assert.deepEqual(parseDshWorkObserveRequest({ ...args, work }), { ...args, work });
  assert.deepEqual(parseDshObserveRequest(args), args);
  assert.equal(parseDshObserveRequest({ ...args, work }), null);
  assert.equal(parseDshWorkObserveRequest(args), null);
  for (const patch of [{ workspaceId: '../s' }, { treeId: 'other' }, { file: 'x' }, { botGrantEpoch: 0 }, { threadId: '' }, { spaceId: null }]) {
    assert.equal(parseDshWorkObserveRequest({ ...args, work: { ...work, ...patch } }), null);
  }
});

test('only a complete nonempty checklist on an ended turn can reach an opted-in reader', () => {
  assert.deepEqual(parseDshWorkObserveReply(reply({})), reply({}));
  assert.equal(parseDshObserveReply(reply({ checklist })), null);
  assert.deepEqual(parseDshWorkObserveReply(reply({ checklist })), reply({ checklist }));
  for (const patch of [{ passed: 1 }, { passed: 3 }, { total: 0, passed: 0 }, { truncated: true }, { name: 'x' }]) {
    assert.equal(parseDshWorkObserveReply(reply({ checklist: { ...checklist, ...patch } })), null);
  }
  for (const kind of ['bound', 'running', 'failed', 'cancelled', 'goal_done']) assert.equal(parseDshWorkObserveReply(reply({ kind, checklist })), null);
  assert.equal(parseDshWorkObserveReply(reply({ files: ['name'] })), null);
});

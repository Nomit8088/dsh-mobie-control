import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as p from '../src/index.ts';

const threadId = 'main:bot_p6:acc_p6';
const base = { goalId: 'g_p6', revision: 2, syncedAt: 1000 };
const item = (itemId, patch = {}) => ({ itemId, label: '事项', route: 'ordinary', delivery: 'prepared', execution: 'unknown', pending: 'none', freshness: 'current', revision: 0, updatedAt: 1000, dependsOn: [], ready: true, ...patch });

test('P6a.1 plan requires explicit capability and strict dependency projection', () => {
  assert.equal(p.BOT_CAP_COORD_PLAN, 'bot/v1/coord-plan');
  assert.equal(p.parseBotCoordRpcArgs('bot/coord/plan', { threadId, goalId: 'g_p6' }).goalId, 'g_p6');
  assert.equal(p.parseBotCoordRpcArgs('bot/coord/plan', { threadId, goalId: 'g_p6', extra: true }), null);
  const result = { ...base, items: [item('i_a'), item('i_b', { dependsOn: ['i_a'], ready: false, reason: 'dependency' })], summary: { total: 2, ready: 1, received: 0, successful: 0, failed: 0, blocked: 1 } };
  assert.deepEqual(p.parseBotCoordResult('bot/coord/plan', result), result);
  assert.equal(p.parseBotCoordResult('bot/coord/plan', { ...result, items: [item('i_a'), item('i_a')] }), null);
  assert.equal(p.parseBotCoordResult('bot/coord/plan', { ...result, items: [item('i_b', { dependsOn: ['i_b'], unexpected: true })] }), null);
});

test('P6b cancel is idempotent and never accepts unknown wire fields', () => {
  const args = { threadId, goalId: 'g_p6', itemId: 'i_a', operationId: 'op_p6', expectedRevision: 1 };
  assert.deepEqual(p.parseBotCoordRpcArgs('bot/coord/cancel', args), args);
  assert.equal(p.parseBotCoordRpcArgs('bot/coord/cancel', { ...args, reason: 'stop' }), null);
  assert.deepEqual(p.parseBotCoordResult('bot/coord/cancel', { goalId: 'g_p6', itemId: 'i_a', revision: 2, state: 'cancelled' }), { goalId: 'g_p6', itemId: 'i_a', revision: 2, state: 'cancelled' });
  assert.equal(p.parseBotCoordResult('bot/coord/cancel', { goalId: 'g_p6', itemId: 'i_a', revision: 2, state: 'cancelled', detail: 'secret' }), null);
});

test('P6b hold toggles only with the goal revision and strict operation arguments', () => {
  const args = { threadId, goalId: 'g_p6', operationId: 'op_hold', expectedRevision: 1, held: true };
  assert.deepEqual(p.parseBotCoordRpcArgs('bot/coord/hold', args), args);
  assert.deepEqual(p.parseBotCoordResult('bot/coord/hold', { goalId: 'g_p6', revision: 2, held: true }), { goalId: 'g_p6', revision: 2, held: true });
  assert.equal(p.parseBotCoordResult('bot/coord/hold', { goalId: 'g_p6', revision: 2, held: true, detail: 'x' }), null);
});

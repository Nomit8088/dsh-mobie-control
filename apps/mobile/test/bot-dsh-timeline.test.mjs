import assert from 'node:assert/strict';
import { test } from 'node:test';
import { botDshTimelineCard } from '../src/store/bot-dsh-timeline.ts';
import { botTaskTimelineView } from '../src/ui/codex/bot-task-view.ts';

const summary = { schemaVersion:1, taskId:'task_a', attemptId:'attempt_a', sessionId:'session_a', treeId:'tree_a', title:'实现闭环', status:'blocked', completedUnits:2, totalUnits:4, weightedProgress:3750, activeItems:['build'], pendingItems:[], pausedItems:[], blockedItems:['approval'], recentResults:[], observedAt:100, snapshotDigest:'a'.repeat(64), freshness:'fresh', truncated:false };
test('Timeline task card exposes progress, blockers and human input without claiming completion', () => {
  const card = botDshTimelineCard(summary, [{ interactionId:'i', taskId:'task_a', attemptId:'attempt_a', kind:'approval', expectedRevision:1, expiresAt:200, status:'pending' }]);
  assert.deepEqual(card, { title:'实现闭环', status:'blocked', progressText:'37.5% · 2/4 项', freshnessText:'刚刚核实', blocked:true, inputRequired:true, unverified:false, activeItems:['build'], blockedItems:['approval'] });
});
test('Stale, revoked and truncated summaries are visibly unverified', () => {
  assert.equal(botDshTimelineCard({ ...summary, freshness:'unknown', truncated:true }).unverified, true);
  assert.equal(botDshTimelineCard({ ...summary, weightedProgress:undefined, freshness:'revoked' }).progressText, '2/4 项');
});

test('Task center detail uses the same Timeline facts as the standalone card', () => {
  assert.deepEqual(botTaskTimelineView(summary).progressText, botDshTimelineCard(summary).progressText);
  assert.equal(botTaskTimelineView(summary).blocked, true);
});

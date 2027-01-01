import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { TimelineObserver, finalizeTask } from '../src/timeline-observer.ts';

const binding = { accountId:'acc_a', nodeId:'node_a', botId:'bot_a', spaceId:'space_a', threadId:'thread_a', hostId:'host_a', workspaceId:'ws_a', sessionId:'session_a', treeId:'tree_a', grantEpoch:1, policyRevision:2, bindingRevision:3 };
const summary = { schemaVersion:1, taskId:'task_a', attemptId:'attempt_a', sessionId:'session_a', treeId:'tree_a', title:'Build', status:'done', completedUnits:1, totalUnits:1, activeItems:[], pendingItems:[], pausedItems:[], blockedItems:[], recentResults:[], observedAt:100, snapshotDigest:'a'.repeat(64), freshness:'fresh', truncated:false };
const observation = { taskId:'task_a', attemptId:'attempt_a', sourceRef:'session/timeline/summary', summary, observedAt:100, snapshotDigest:summary.snapshotDigest, freshness:'fresh', truncated:false };
const authority = { isRegistered: () => true };

test('Timeline observer persists task and attempt coordinates and recovers without replay', async () => {
  const db = new DatabaseSync(':memory:'); let reads = 0;
  const observer = new TimelineObserver(db, { read: async request => { reads++; assert.equal(request.taskId, 'task_a'); return observation; } }, () => 100, authority);
  observer.register({ taskId:'task_a', attemptId:'attempt_a', sourceRef:'session/timeline/summary', binding });
  const row = await observer.observe('task_a', 'attempt_a', new AbortController().signal);
  assert.equal(reads, 1); assert.equal(row.observation.summary.status, 'done');
  const recovered = observer.recover('task_a', 'attempt_a');
  assert.equal(recovered.observation.snapshotDigest, 'a'.repeat(64)); assert.equal(reads, 1);
});

test('W0 S098 a complete fresh checklist is observable, with no goal or file verification', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const observer = new TimelineObserver(db, { read: async () => observation }, () => 100, authority);
  observer.register({ taskId: summary.taskId, attemptId: summary.attemptId, sourceRef: observation.sourceRef, binding });
  const row = await observer.observe(summary.taskId, summary.attemptId, new AbortController().signal);
  const timeline = row.observation.summary;
  assert.equal(timeline.status, 'done');
  assert.equal(timeline.completedUnits, timeline.totalUnits);
  assert.equal(timeline.truncated, false);
  assert.equal(timeline.freshness, 'fresh');
  assert.equal(finalizeTask({ taskId: summary.taskId, attemptId: summary.attemptId, evidence: [], timeline,
    deliveryVerified: true, executionVerified: true, artifactsVerified: false }, 101).status, 'review-required');
  assert.deepEqual(observer.recover(summary.taskId, summary.attemptId).observation, row.observation);
});

test('Unknown observation stays unknown and finalization requires all evidence', async () => {
  const db = new DatabaseSync(':memory:');
  const observer = new TimelineObserver(db, { read: async () => { throw new Error('offline'); } }, () => 200, authority);
  observer.register({ taskId:'task_b', attemptId:'attempt_b', sourceRef:'session/timeline/summary', binding });
  const row = await observer.observe('task_b', 'attempt_b', new AbortController().signal);
  assert.equal(row.freshness, 'unknown'); assert.equal(row.error, 'dsh/host-offline');
  const evidence = [{ evidenceId:'e_final',taskId:'task_a',attemptId:'attempt_a',kind:'finalization',authority:'bot-runtime',sourceRef:'ledger',payloadDigest:'b'.repeat(64),observedAt:100 }];
  const completeEvidence = [...evidence, ...['delivery','execution','artifact','timeline'].map((kind, i) => ({ evidenceId:`e_${kind}`,taskId:'task_a',attemptId:'attempt_a',kind,authority:'dsh',sourceRef:kind,payloadDigest:String(i + 1).padStart(64, '0'),observedAt:100 }))];
  assert.equal(finalizeTask({taskId:'task_a',attemptId:'attempt_a',evidence,timeline:summary,deliveryVerified:true,executionVerified:true,artifactsVerified:false}).status, 'review-required');
  assert.equal(finalizeTask({taskId:'task_a',attemptId:'attempt_a',evidence:completeEvidence,timeline:summary,deliveryVerified:true,executionVerified:true,artifactsVerified:true}).status, 'completed');
});

test('Finalization rejects forged or cross-attempt evidence even when booleans are true', () => {
  const forged = [{ evidenceId:'e_final',taskId:'task_a',attemptId:'other_attempt',kind:'finalization',authority:'bot-runtime',sourceRef:'ledger',payloadDigest:'b'.repeat(64),observedAt:100 }];
  assert.equal(finalizeTask({ taskId:'task_a', attemptId:'attempt_a', evidence:forged, timeline:summary, deliveryVerified:true, executionVerified:true, artifactsVerified:true }).status, 'review-required');
});

test('Background watch reuses the original coordinates and notifies only on change', async () => {
  const db = new DatabaseSync(':memory:'); let reads = 0; const changes = [];
  const reader = { read: async request => ({ ...observation, taskId: request.taskId, attemptId: request.attemptId, summary: { ...summary, taskId: request.taskId, attemptId: request.attemptId, snapshotDigest: reads++ === 0 ? 'a'.repeat(64) : 'c'.repeat(64) }, snapshotDigest: reads === 1 ? 'a'.repeat(64) : 'c'.repeat(64) }) };
  const observer = new TimelineObserver(db, reader, () => 100, authority);
  observer.register({ taskId:'task_watch', attemptId:'attempt_watch', sourceRef:'session/timeline/summary', binding });
  const stop = observer.watch('task_watch', 'attempt_watch', { intervalMs: 10, onChange: (next) => changes.push(next.observation?.snapshotDigest) });
  await new Promise(resolve => setTimeout(resolve, 35));
  stop(); observer.close();
  assert.ok(reads >= 2); assert.deepEqual(changes.slice(0, 2), ['a'.repeat(64), 'c'.repeat(64)]);
});

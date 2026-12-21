import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as p from '../src/index.ts';

const binding = {
  accountId: 'acc_' + 'a'.repeat(22), nodeId: 'bn_' + 'b'.repeat(32), botId: 'bot_' + 'c'.repeat(32),
  spaceId: 'space_main', threadId: 'thread_1', hostId: 'h_' + 'd'.repeat(32), workspaceId: 'ws_1',
  sessionId: 'session_1', treeId: 'tree_1', grantEpoch: 2, policyRevision: 3, bindingRevision: 4,
};
const summary = {
  schemaVersion: 1, taskId: 'task_1', attemptId: 'attempt_1', sessionId: 'session_1', treeId: 'tree_1',
  title: 'Build', status: 'active', completedUnits: 1, totalUnits: 3, weightedProgress: 2500,
  activeItems: ['leaf_2'], pendingItems: ['leaf_3'], pausedItems: [], blockedItems: [], recentResults: ['compiled'],
  observedAt: 1000, snapshotDigest: 'a'.repeat(64), freshness: 'fresh', truncated: false,
};

test('Timeline summary contract keeps task and attempt coordinates separate', () => {
  const request = { schemaVersion: 1, taskId: 'task_1', attemptId: 'attempt_1', sourceRef: 'user:message_1', binding };
  assert.deepEqual(p.parseDshTimelineSummaryRequest(request), request);
  assert.equal(p.parseDshTimelineSummary({ ...request, binding }), null);
  assert.deepEqual(p.parseDshTimelineSummary(summary), summary);
  assert.equal(p.parseDshTimelineSummary({ ...summary, truncated: true }), null);
  const { weightedProgress: _weightedProgress, snapshotDigest: _snapshotDigest, ...truncated } = summary;
  assert.equal(p.parseDshTimelineSummary({ ...truncated, truncated: true }).truncated, true);
});

test('Observations, evidence, interaction and finalization require strict references', () => {
  const observation = { taskId: 'task_1', attemptId: 'attempt_1', sourceRef: 'session/timeline/summary', summary,
    observedAt: 1000, freshness: 'fresh', snapshotDigest: summary.snapshotDigest, truncated: false };
  assert.deepEqual(p.parseDshTimelineObservation(observation), observation);
  assert.equal(p.parseDshTimelineObservation({ ...observation, taskId: 'other' }), null);
  const evidence = { evidenceId: 'evidence_1', taskId: 'task_1', attemptId: 'attempt_1', kind: 'timeline', authority: 'bridge',
    sourceRef: 'session/timeline/summary', payloadDigest: 'b'.repeat(64), observedAt: 1000 };
  assert.deepEqual(p.parseDshEvidenceRecord(evidence), evidence);
  const interaction = { interactionId: 'interaction_1', taskId: 'task_1', attemptId: 'attempt_1', kind: 'approval',
    expectedRevision: 0, expiresAt: 2000, status: 'pending', workbenchRef: 'session_1' };
  assert.deepEqual(p.parseDshHumanInteraction(interaction), interaction);
  const finalization = { taskId: 'task_1', finalizationEvidenceRef: 'evidence_2', status: 'completed', finalizedAt: 3000 };
  assert.deepEqual(p.parseDshTaskFinalization(finalization), finalization);
});

test('Timeline schema remains independent from Runtime revisions', () => {
  assert.equal(p.BOT_DSH_TIMELINE_SCHEMA_VERSION, 1);
  assert.equal(p.BOT_CAP_DSH_TIMELINE_READ, 'bot/v1/dsh-timeline-read');
  assert.equal(p.BOT_DSH_TIMELINE_LOCATE_METHOD, 'session/timeline/locate');
  const { treeId: _omitted, ...locateBinding } = binding;
  const locateReq = { schemaVersion: 1, binding: locateBinding };
  assert.deepEqual(p.parseDshTimelineLocateRequest(locateReq), locateReq);
  assert.equal(p.parseDshTimelineLocateRequest({ schemaVersion: 1, binding }), null);
  const locateReply = { schemaVersion: 1, sessionId: 'session_1', activeTreeId: 'tree_1', treeIds: ['tree_1', 'tree_2'] };
  assert.deepEqual(p.parseDshTimelineLocateReply(locateReply), locateReply);
  assert.deepEqual(p.parseDshTimelineLocateReply({ schemaVersion: 1, sessionId: 'session_1', activeTreeId: null, treeIds: [] }),
    { schemaVersion: 1, sessionId: 'session_1', activeTreeId: null, treeIds: [] });
  assert.equal(p.parseDshTimelineLocateReply({ schemaVersion: 1, sessionId: 'session_1', activeTreeId: 'tree_missing', treeIds: ['tree_1'] }), null);
  assert.equal(p.parseDshTimelineLocateReply({ schemaVersion: 1, sessionId: 'session_1', activeTreeId: 'tree_1', treeIds: ['tree_1', 'tree_1'] }), null);
});

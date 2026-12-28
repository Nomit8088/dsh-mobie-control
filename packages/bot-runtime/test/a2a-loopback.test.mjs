import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { parseDshTimelineObservation } from '@dsh-mobile/protocol';
import { TimelineObserver, finalizeTask } from '../src/timeline-observer.ts';
import { botDshTimelineCard } from '../../../apps/mobile/src/store/bot-dsh-timeline.ts';
import { projectNodePermissions } from '../../gateway/src/platform-bot-policy.ts';

const binding = { accountId:'acc_a', nodeId:'node_a', botId:'bot_a', spaceId:'space_a', threadId:'thread_a', hostId:'host_a', workspaceId:'ws_a', sessionId:'session_a', treeId:'tree_a', grantEpoch:1, policyRevision:2, bindingRevision:3 };
const summary = { schemaVersion:1, taskId:'task_a', attemptId:'attempt_a', sessionId:'session_a', treeId:'tree_a', title:'Loopback', status:'done', completedUnits:1, totalUnits:1, activeItems:[], pendingItems:[], pausedItems:[], blockedItems:[], recentResults:['tests passed'], observedAt:100, snapshotDigest:'a'.repeat(64), freshness:'fresh', truncated:false };
const rawObservation = { taskId:'task_a', attemptId:'attempt_a', sourceRef:'session/timeline/summary', summary, observedAt:100, snapshotDigest:summary.snapshotDigest, freshness:'fresh', truncated:false };

test('Bot–Bridge–Runtime–App–Gateway loopback keeps authority and evidence boundaries', async () => {
  assert.deepEqual(parseDshTimelineObservation(rawObservation), rawObservation);
  const permissions = { search:false, browser:false, schedules:false, connectors:false, dshDispatch:true };
  const capabilities = { dshDispatch:true };
  assert.equal(projectNodePermissions(permissions, capabilities, true, true).dshDispatch, true);
  assert.equal(projectNodePermissions(permissions, capabilities, true, false).dshDispatch, undefined);
  assert.equal(projectNodePermissions({ ...permissions, dshDispatch:false }, capabilities, true, true).dshDispatch, undefined);
  const db = new DatabaseSync(':memory:');
  const observer = new TimelineObserver(db, { read: async request => { assert.deepEqual(request.binding, binding); return rawObservation; } }, () => 100, { isRegistered: () => true });
  observer.register({ taskId:'task_a', attemptId:'attempt_a', sourceRef:'session/timeline/summary', binding });
  const observed = await observer.observe('task_a', 'attempt_a', new AbortController().signal);
  const card = botDshTimelineCard(observed.observation.summary);
  assert.equal(card.unverified, false); assert.equal(card.status, 'done');
  const evidence = [{ evidenceId:'e_final', taskId:'task_a', attemptId:'attempt_a', kind:'finalization', authority:'bot-runtime', sourceRef:'ledger', payloadDigest:'b'.repeat(64), observedAt:100 }, ...['delivery','execution','artifact','timeline'].map((kind, i) => ({ evidenceId:`e_${kind}`, taskId:'task_a', attemptId:'attempt_a', kind, authority:'dsh', sourceRef:kind, payloadDigest:String(i + 1).padStart(64, '0'), observedAt:100 }))];
  assert.equal(finalizeTask({ taskId:'task_a', attemptId:'attempt_a', evidence, timeline:observed.observation.summary, deliveryVerified:true, executionVerified:true, artifactsVerified:true }).status, 'completed');
});

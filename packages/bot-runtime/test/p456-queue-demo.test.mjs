import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openNode } from './p456-queue-fixture.mjs';

test('P456 demo: offline stage → edit → restart → reconnect review reminds only → withdraw → back-fill keeps withdrawn', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'p456-demo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'ledger.sqlite');
  const calls = { sends: 0, lookups: 0, statusCalls: 0 };
  const tally = f => { for (const k of Object.keys(calls)) calls[k] += f.host[k]; };
  let f = openNode(path);
  const { taskId, revision } = await f.prepare();
  await f.send(taskId); // original P3 command: host reports turn 7 running
  f.clock.online = false;
  f.clock.now = 2000;
  const { item } = await f.queue('stage', { operationId: 'stage', taskId, expectedRevision: revision, messageId: 'note', expiresAt: 200000 });
  f.clock.now = 3000;
  const edited = (await f.queue('edit', { operationId: 'edit', taskId, itemId: item.itemId, expectedRevision: 1, messageId: 'edit' })).item;
  tally(f);
  f.db.close();

  f = openNode(path);
  f.clock.now = 4000;
  f.host.lookupPhase = 'completed';
  f.host.seq = 10; // the synthetic host's event log survives the node restart
  const reviewed = (await f.queue('review', { taskId, itemId: item.itemId })).item;
  const reconnect = { commands: f.count('task_commands'), sends: f.host.sends };
  f.clock.now = 5000;
  const withdrawn = (await f.queue('withdraw', { operationId: 'withdraw', taskId, itemId: item.itemId, expectedRevision: 2 })).item;
  const firstPass = f.queueEvents(taskId).map(e => [e.seq, e.queueRevision, e.queueState]);
  // Second back-fill pass over every fact (lost watermark): dedupe rows keep it exactly-once.
  f.db.exec(`DELETE FROM task_records WHERE kind='queueWatermark'`);
  const list = await f.queue('list', { taskId });
  const detail = await f.rpc('get', { taskId });
  const events = await f.allEvents(taskId);
  const oldClient = await f.allEvents(taskId, false);
  tally(f);

  assert.deepEqual([item.state, item.reason], ['staged', 'verify-original']);
  assert.deepEqual([edited.state, edited.queueRevision, edited.reason], ['staged', 2, 'verify-original']);
  assert.deepEqual([reviewed.state, reviewed.queueRevision, reviewed.reason], ['staged', 2, 'confirm']);
  assert.deepEqual(reconnect, { commands: 1, sends: 0 });
  assert.deepEqual([withdrawn.state, withdrawn.queueRevision, withdrawn.reason], ['withdrawn', 3, undefined]);
  assert.deepEqual(list.items.map(i => [i.itemId, i.state, i.queueRevision]), [[item.itemId, 'withdrawn', 3]]);
  const queueEvents = events.filter(e => e.kind === 'queue_item_updated');
  assert.deepEqual(firstPass.map(([, r, s]) => [r, s]), [[1, 'staged'], [2, 'staged'], [3, 'withdrawn']]);
  assert.deepEqual(queueEvents.map(e => e.seq), firstPass.map(([seq]) => seq));
  assert.deepEqual(queueEvents.map(e => [e.queueRevision, e.queueState, e.recordedAt]), [[1, 'staged', 2000], [2, 'staged', 3000], [3, 'withdrawn', 5000]]);
  assert.ok(events.every((e, i) => e.seq === i + 1), 'contiguous task seqs');
  assert.equal(detail.task.lastSeq, events.at(-1).seq);
  assert.equal(detail.task.state, 'completed');
  assert.deepEqual(oldClient.map(e => e.seq), events.filter(e => e.kind !== 'queue_item_updated').map(e => e.seq));
  const rows = { facts: f.count('task_queue_facts'), items: f.count('task_queue_items'), eventSource: f.dedupeRows(),
    commands: f.count('task_commands') };
  assert.deepEqual(rows, { facts: 3, items: 1, eventSource: 3, commands: 1 });
  assert.deepEqual(calls, { sends: 1, lookups: 1, statusCalls: 0 });
  assert.doesNotMatch(JSON.stringify(events), /测试原文/);
  console.log(JSON.stringify({ demo: 'p456-queue', item: item.itemId.slice(0, 8), states: queueEvents.map(e => e.queueState),
    seqs: queueEvents.map(e => e.seq), lastSeq: detail.task.lastSeq, taskState: detail.task.state, review: reviewed.reason,
    rows, calls, oldClientEvents: oldClient.length }));
  f.db.close();
});

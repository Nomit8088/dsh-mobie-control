import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BOT_TASK_QUEUE_MAX_ITEMS } from '@dsh-mobile/protocol';
import { digest } from '../lib/task-context.js';
import { openNode, scope } from './p456-queue-fixture.mjs';

const fixturePath = fileURLToPath(new URL('./p456-queue-fixture.mjs', import.meta.url));
const owner = digest(scope);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'p456-queue-'));
  const path = join(dir, 'ledger.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    path,
    open(options) { const f = openNode(path, options); t.after(() => { if (f.db.isOpen) f.db.close(); }); return f; },
  };
}
const stageArgs = (taskId, expectedRevision, messageId = 'note', operationId = 'stage', expiresAt = 200000) =>
  ({ operationId, taskId, expectedRevision, messageId, expiresAt });
const lastSeq = async (f, taskId) => (await f.rpc('get', { taskId })).task.lastSeq;
const oldParser = f => e => e.kind !== 'queue_item_updated' && !['itemId', 'ordinal', 'queueRevision', 'queueState'].some(k => k in e)
  && f.parseEvent(e) !== null;

test('P456 regression: staged/edited/withdrawn facts reach task events through the business entry points', async t => {
  const { open } = fixture(t);
  let f = open();
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const before = await f.rpc('get', { taskId });
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  assert.deepEqual([item.state, item.reason, item.ordinal, item.queueRevision], ['staged', 'await-host', 1, 1]);
  await f.queue('edit', { operationId: 'edit', taskId, itemId: item.itemId, expectedRevision: 1, messageId: 'edit' });
  await f.queue('withdraw', { operationId: 'withdraw', taskId, itemId: item.itemId, expectedRevision: 2 });
  f.db.close();
  f = open();
  f.clock.online = false;
  const after = await f.rpc('get', { taskId });
  assert.equal(after.task.lastSeq, before.task.lastSeq + 3);
  // P4 detail shape is unchanged: no queue entry in bot/task/get.
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
  const page = await f.events(taskId, before.task.lastSeq);
  assert.deepEqual(page.events.map(e => [e.kind, e.source, e.queueRevision, e.queueState, e.summary]), [
    ['queue_item_updated', 'human', 1, 'staged', '已暂存补充消息'],
    ['queue_item_updated', 'human', 2, 'staged', '已修改暂存消息'],
    ['queue_item_updated', 'human', 3, 'withdrawn', '已撤回暂存消息'],
  ]);
  for (const event of page.events) {
    assert.deepEqual(f.parseEvent(event), event);
    assert.deepEqual([event.itemId, event.ordinal, event.revision], [item.itemId, 1, revision]);
    assert.doesNotMatch(JSON.stringify(event), /测试原文|grant_|session/);
  }
  // Re-reads never duplicate.
  await f.rpc('get', { taskId });
  await f.queue('list', { taskId });
  await f.rpc('list', {});
  assert.equal(await lastSeq(f, taskId), after.task.lastSeq);
  // The P5 isolated entry point projects through the same hook.
  const direct = await f.service.queue.handle(scope, { action: 'stage', taskId, operationId: 'direct', taskRevision: revision,
    messageId: 'next', expiresAt: 200000 }, f.sources);
  const tail = await f.events(taskId, after.task.lastSeq);
  assert.deepEqual(tail.events.map(e => [e.itemId, e.ordinal, e.queueState]), [[direct.itemId, 2, 'staged']]);
  assert.equal(f.count('task_commands'), 0);
  assert.equal(f.host.sends + f.host.lookups + f.host.statusCalls, 0);
});

test('P456 dedupe survives restart, lost watermark and maxEventsPerTask pruning', async t => {
  const { open } = fixture(t);
  let f = open({ maxEventsPerTask: 3 });
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  for (let r = 1; r <= 5; r++) {
    await f.queue('edit', { operationId: `edit-${r}`, taskId, itemId: item.itemId, expectedRevision: r, messageId: r % 2 ? 'edit' : 'note' });
  }
  assert.equal(f.count('task_queue_facts'), 6);
  assert.equal(f.dedupeRows(), 6);
  assert.equal(f.count('task_events'), 3);
  const seq = await lastSeq(f, taskId);
  f.db.close();
  f = open({ maxEventsPerTask: 3 });
  f.clock.online = false;
  f.db.exec("DELETE FROM task_records WHERE kind='queueWatermark'");
  assert.equal(await lastSeq(f, taskId), seq);
  await f.queue('list', { taskId });
  assert.equal(await lastSeq(f, taskId), seq);
  assert.equal(f.dedupeRows(), 6);
  const retained = (await f.events(taskId, 0)).events;
  assert.deepEqual(retained.map(e => e.queueRevision), [4, 5, 6]);
  // Withdrawn stays terminal under pruning and re-projection.
  await f.queue('withdraw', { operationId: 'w', taskId, itemId: item.itemId, expectedRevision: 6 });
  f.db.exec("DELETE FROM task_records WHERE kind='queueWatermark'");
  const list = await f.queue('list', { taskId });
  assert.deepEqual(list.items.map(i => [i.state, i.reason]), [['withdrawn', undefined]]);
  assert.equal(f.queueEvents(taskId).at(-1).queueState, 'withdrawn');
  assert.equal(f.dedupeRows(), 7);
});

test('P456 legacy facts are back-filled once, in fact order, bounded per read', async t => {
  const f = fixture(t).open({ maxEventsPerTask: 5000 });
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  for (let r = 1; r <= 1030; r++) {
    await f.queue('edit', { operationId: `edit-${r}`, taskId, itemId: item.itemId, expectedRevision: r, messageId: r % 2 ? 'edit' : 'note' });
  }
  // Pre-integration ledger: facts only, no queue events, dedupe rows or watermark.
  f.db.exec(`DELETE FROM task_events WHERE kind='queue_item_updated';
    DELETE FROM task_records WHERE kind IN ('eventSource','queueWatermark')`);
  await f.rpc('get', { taskId });
  // Eight bounded passes of 128 facts within one read.
  assert.equal(f.queueEvents(taskId).length, 1024);
  await f.rpc('events', { taskId, afterSeq: 0, limit: 1 });
  const events = f.queueEvents(taskId);
  assert.deepEqual(events.map(e => e.queueRevision), Array.from({ length: 1031 }, (_, i) => i + 1));
  assert.ok(events.every((e, i) => i === 0 || e.seq === events[i - 1].seq + 1));
  await f.rpc('get', { taskId });
  assert.equal(f.queueEvents(taskId).length, 1031);
});

test('P456 watermark ahead of recreated queue tables restarts the scan (R7)', async t => {
  const { open } = fixture(t);
  let f = open();
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision, 'note', 'a'));
  await f.queue('edit', { operationId: 'b', taskId, itemId: item.itemId, expectedRevision: 1, messageId: 'edit' });
  await f.queue('withdraw', { operationId: 'c', taskId, itemId: item.itemId, expectedRevision: 2 });
  assert.equal(f.queueEvents(taskId).length, 3);
  // Restore of the queue tables only: the watermark (rowid 3) survives in task_records.
  f.db.exec('DROP TABLE task_queue_items; DROP TABLE task_queue_facts; DROP TABLE task_queue_freeze; DROP TABLE task_queue_stops');
  f.db.close();
  f = open();
  f.clock.online = false;
  const { item: fresh } = await f.queue('stage', stageArgs(taskId, revision, 'next', 'd'));
  await f.queue('edit', { operationId: 'e', taskId, itemId: fresh.itemId, expectedRevision: 1, messageId: 'more' });
  await f.queue('edit', { operationId: 'f', taskId, itemId: fresh.itemId, expectedRevision: 2, messageId: 'next' });
  await f.queue('edit', { operationId: 'g', taskId, itemId: fresh.itemId, expectedRevision: 3, messageId: 'more' });
  await f.rpc('get', { taskId });
  const events = f.queueEvents(taskId);
  assert.deepEqual(events.slice(3).map(e => [e.itemId, e.queueRevision]),
    [[fresh.itemId, 1], [fresh.itemId, 2], [fresh.itemId, 3], [fresh.itemId, 4]]);
  // VACUUM-style renumbering: the mark no longer points at the same fact, the dedupe rows keep it exactly-once.
  f.db.exec("UPDATE task_records SET data=json_set(data,'$.sourceKey','x') WHERE kind='queueWatermark'");
  await f.rpc('get', { taskId });
  assert.equal(f.queueEvents(taskId).length, 7);
});

test('P456 SIGKILL after the fact commit, before projection: each missing event appears exactly once', async t => {
  const { open, path } = fixture(t);
  const child = spawnSync(process.execPath, [fixturePath, 'crash-project', path], { encoding: 'utf8', timeout: 20000 });
  assert.ifError(child.error);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  const { taskId, item } = JSON.parse(child.stdout.split('\n')[0]);
  const f = open();
  f.clock.online = false;
  assert.equal(f.count('task_queue_facts'), 2);
  assert.deepEqual(f.queueEvents(taskId).map(e => e.queueRevision), [1]);
  await f.rpc('get', { taskId });
  await f.rpc('get', { taskId });
  await f.queue('list', { taskId });
  const events = f.queueEvents(taskId);
  assert.deepEqual(events.map(e => [e.itemId, e.queueRevision, e.queueState]), [[item.itemId, 1, 'staged'], [item.itemId, 2, 'staged']]);
  assert.equal(f.dedupeRows(), 2);
});

test('P456 revoked access refuses projection; a later authorized read back-fills', async t => {
  const f = fixture(t).open();
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  await f.queue('stage', stageArgs(taskId, revision));
  f.clock.now = 200001;
  f.service.queue.expireDue();
  assert.equal(f.queueEvents(taskId).length, 1);
  f.clock.allowed = false;
  await assert.rejects(f.rpc('get', { taskId }), /revoked/);
  await assert.rejects(f.queue('list', { taskId }), /revoked/);
  assert.throws(() => f.service.projectQueue(owner, taskId, f.sources), /revoked/);
  assert.equal(f.queueEvents(taskId).length, 1);
  f.clock.allowed = true;
  const list = await f.queue('list', { taskId });
  assert.deepEqual(list.items.map(i => [i.state, i.reason]), [['expired', undefined]]);
  assert.deepEqual(f.queueEvents(taskId).map(e => [e.queueState, e.source, e.summary]),
    [['staged', 'human', '已暂存补充消息'], ['expired', 'system', '暂存消息已过期']]);
});

test('P456 old clients: queue events stripped, cursor advances past them, loop terminates', async t => {
  const f = fixture(t).open();
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  f.clock.online = true;
  await f.send(taskId);
  f.clock.online = false;
  await f.queue('edit', { operationId: 'edit', taskId, itemId: item.itemId, expectedRevision: 1, messageId: 'edit' });
  await f.queue('withdraw', { operationId: 'withdraw', taskId, itemId: item.itemId, expectedRevision: 2 });
  const all = await f.allEvents(taskId);
  const last = all.at(-1).seq;
  assert.equal(all.filter(e => e.kind === 'queue_item_updated').length, 3);
  const visible = all.filter(e => e.kind !== 'queue_item_updated').map(e => e.seq);
  const accepts = oldParser(f);
  for (const limit of [1, 2, 50]) {
    let cursor = 0, rounds = 0;
    const seen = [];
    for (;;) {
      assert.ok(++rounds <= last + 1, 'old client cursor stuck');
      const page = await f.rpc('events', { taskId, afterSeq: cursor, limit }, false);
      for (const event of page.events) { assert.ok(accepts(event), JSON.stringify(event)); seen.push(event.seq); }
      assert.ok(page.nextSeq > cursor || !page.hasMore);
      cursor = page.nextSeq;
      if (!page.hasMore) break;
    }
    assert.deepEqual(seen, visible);
    assert.equal(cursor, last);
  }
  // Trailing queue-only tail: one empty page that moves the cursor to lastSeq.
  const tail = await f.rpc('events', { taskId, afterSeq: visible.at(-1), limit: 5 }, false);
  assert.deepEqual([tail.events.length, tail.nextSeq, tail.hasMore, tail.resetRequired], [0, last, false, false]);
  const legacyGet = await f.rpc('get', { taskId }, false);
  assert.equal(legacyGet.task.lastSeq, last);
  assert.doesNotMatch(JSON.stringify(legacyGet), /queue/);
});

test('P456 stage rejects answers, replies, corrections, non-human and already-used messages; caps items per task', async t => {
  const f = fixture(t).open();
  f.messages.set('question', { ...f.messages.get('base'), messageId: 'question', source: 'dsh', text: 'q', options: [{ id: 'yes', text: 'yes' }] });
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  for (const [messageId, code] of [['answer', 'permission/denied'], ['reply', 'permission/denied'], ['fix', 'permission/denied'],
    ['bot', 'permission/denied'], ['base', 'permission/denied']]) {
    await assert.rejects(f.queue('stage', stageArgs(taskId, revision, messageId, `op-${messageId}`)), { code }, messageId);
  }
  // In another (unprepared) context.
  f.clock.online = true;
  const { routes: [{ routeId }] } = await f.rpc('resolve', { messageIds: ['more'] });
  await f.rpc('context/build', { routeId, messageIds: ['more'], operationId: 'other-build' });
  f.clock.online = false;
  await assert.rejects(f.queue('stage', stageArgs(taskId, revision, 'more', 'op-more')), { code: 'protocol/args-invalid' });
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  // Already in another live item; free again after withdrawal.
  await assert.rejects(f.queue('stage', stageArgs(taskId, revision, 'note', 'dup')), { code: 'protocol/args-invalid' });
  await assert.rejects(f.queue('edit', { operationId: 'e', taskId, itemId: item.itemId, expectedRevision: 1, messageId: 'more' }),
    { code: 'protocol/args-invalid' });
  await f.queue('withdraw', { operationId: 'w', taskId, itemId: item.itemId, expectedRevision: 1 });
  await f.queue('stage', stageArgs(taskId, revision, 'note', 'dup'));
  // Replay with identical args returns the item without a new fact.
  const facts = f.count('task_queue_facts');
  const replay = await f.queue('stage', stageArgs(taskId, revision, 'note', 'dup'));
  assert.equal(replay.item.ordinal, 2);
  assert.equal(f.count('task_queue_facts'), facts);
  await assert.rejects(f.queue('stage', stageArgs(taskId, revision, 'next', 'dup')), { code: 'turn/request-id-conflict' });
  for (let i = 3; i <= BOT_TASK_QUEUE_MAX_ITEMS; i++) {
    f.messages.set(`m${i}`, { ...f.messages.get('base'), messageId: `m${i}`, text: `m${i}` });
    await f.queue('stage', stageArgs(taskId, revision, `m${i}`, `s${i}`));
  }
  f.messages.set('over', { ...f.messages.get('base'), messageId: 'over', text: 'over' });
  await assert.rejects(f.queue('stage', stageArgs(taskId, revision, 'over', 'over')), { code: 'protocol/args-invalid' });
  const list = await f.queue('list', { taskId });
  assert.equal(list.items.length, BOT_TASK_QUEUE_MAX_ITEMS);
  assert.deepEqual(list.items.slice(0, 3).map(i => [i.ordinal, i.state, i.reason]),
    [[1, 'withdrawn', undefined], [2, 'staged', 'await-host'], [3, 'staged', 'earlier-item']]);
});

test('P456 revoked tasks: list and withdraw only, never confirm, zero external calls', async t => {
  for (const revoke of ['host', 'detach', 'expiry']) {
    const f = fixture(t).open();
    const { taskId, revision } = await f.prepare();
    f.clock.online = false;
    const { item } = await f.queue('stage', stageArgs(taskId, revision));
    const { item: second } = await f.queue('stage', stageArgs(taskId, revision, 'next', 'second', 300000));
    f.clock.online = true;
    if (revoke === 'expiry') {
      // Claim the first item, then let the task grant lapse: the claim can only be withdrawn.
      await f.service.queue.handle(scope, { action: 'claim', taskId, itemId: item.itemId, expectedRevision: 1 }, f.sources);
      f.clock.now = 301000;
    }
    if (revoke === 'host') f.clock.hostAuthorized = false;
    if (revoke === 'detach') await f.rpc('detach', { taskId, operationId: 'detach', expectedRevision: revision });
    const list = await f.queue('list', { taskId });
    const expected = revoke === 'expiry' ? [['claimed', 'revoked'], ['expired', undefined]] : [['staged', 'revoked'], ['staged', 'revoked']];
    assert.deepEqual(list.items.map(i => [i.state, i.reason]), expected, revoke);
    if (revoke === 'host') {
      await assert.rejects(f.queue('review', { taskId, itemId: item.itemId }), { code: 'permission/denied' });
      await assert.rejects(f.queue('submit', { operationId: 'sub', taskId, itemId: item.itemId, expectedRevision: 1 }), { code: 'permission/denied' });
      await assert.rejects(f.queue('stage', stageArgs(taskId, revision, 'more', 'more')), { code: 'permission/denied' });
    } else {
      const state = revoke === 'expiry' ? ['expired', undefined] : ['staged', 'revoked'];
      const review = (await f.queue('review', { taskId, itemId: second.itemId })).item;
      assert.deepEqual([review.state, review.reason], state);
      const sub = await f.queue('submit', { operationId: 'sub', taskId, itemId: second.itemId, expectedRevision: 1 });
      assert.deepEqual([sub.item.state, sub.item.reason, sub.receipt], [...state, undefined]);
    }
    const withdrawn = await f.queue('withdraw', { operationId: 'w', taskId, itemId: item.itemId, expectedRevision: revoke === 'expiry' ? 2 : 1 });
    assert.equal(withdrawn.item.state, 'withdrawn');
    assert.ok(!JSON.stringify(await f.queue('list', { taskId })).includes('"confirm"'));
    assert.deepEqual([f.host.sends, f.host.lookups, f.host.statusCalls, f.count('task_commands')], [0, 0, 0, 0], revoke);
  }
});

test('P456 list/get/review/reconnect create no command; explicit submit sends once and replays verbatim', async t => {
  const { open } = fixture(t);
  let f = open();
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  f.db.close();
  f = open();
  for (let i = 0; i < 2; i++) {
    await f.queue('list', { taskId });
    await f.rpc('get', { taskId });
    assert.equal((await f.queue('review', { taskId, itemId: item.itemId })).item.reason, 'confirm');
    assert.equal((await f.queue('review', { taskId, itemId: item.itemId }, { execute: false })).item.reason, 'await-host');
  }
  assert.deepEqual([f.host.sends, f.host.lookups, f.host.statusCalls, f.count('task_commands')], [0, 0, 0, 0]);
  const args = { operationId: 'submit', taskId, itemId: item.itemId, expectedRevision: 1 };
  const result = await f.queue('submit', args);
  assert.equal(result.item.state, 'submitted');
  assert.equal(result.item.reason, undefined);
  assert.equal(result.receipt.phase, 'running');
  assert.equal(f.host.sends, 1);
  const detail = await f.rpc('get', { taskId });
  assert.equal(detail.task.latestCommand.commandId, result.item.commandId);
  assert.equal(detail.task.state, 'running');
  assert.equal(detail.task.revision, revision + 1);
  const events = await f.allEvents(taskId);
  const queueStates = events.filter(e => e.kind === 'queue_item_updated').map(e => e.queueState);
  assert.deepEqual(queueStates, ['staged', 'claimed', 'submitted']);
  assert.equal(events.find(e => e.queueState === 'submitted').commandId, result.item.commandId);
  // Duplicate operationId: same response, no extra events, facts or calls.
  const totals = [f.count('task_events'), f.count('task_queue_facts'), f.count('task_commands')];
  assert.deepEqual(await f.queue('submit', args), result);
  assert.deepEqual([f.count('task_events'), f.count('task_queue_facts'), f.count('task_commands'), f.host.sends], [...totals, 1]);
  await assert.rejects(f.queue('submit', { ...args, expectedRevision: 2 }), { code: 'turn/request-id-conflict' });
  // A consumed item can never be withdrawn or re-staged.
  await assert.rejects(f.queue('withdraw', { operationId: 'w', taskId, itemId: item.itemId, expectedRevision: 3 }));
});

test('P456 predecessor: unresolved → verify-original without a claim; completed → confirm then submit', async t => {
  const f = fixture(t).open();
  const { taskId, revision } = await f.prepare();
  await f.send(taskId);
  assert.equal(f.host.sends, 1);
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  assert.equal(item.reason, 'verify-original');
  assert.equal(item.original.phase, 'running');
  f.clock.online = true;
  f.host.lookupPhase = 'running';
  const facts = f.count('task_queue_facts');
  const blocked = await f.queue('submit', { operationId: 'submit', taskId, itemId: item.itemId, expectedRevision: 1 });
  assert.deepEqual([blocked.item.state, blocked.item.reason, blocked.receipt], ['staged', 'verify-original', undefined]);
  assert.equal(f.count('task_queue_facts'), facts);
  assert.deepEqual([f.host.sends, f.host.lookups], [1, 1]);
  f.host.lookupPhase = 'completed';
  f.host.turn = '8';
  const done = await f.queue('submit', { operationId: 'submit-2', taskId, itemId: item.itemId, expectedRevision: 1 });
  assert.equal(done.item.state, 'submitted');
  assert.deepEqual([f.host.sends, f.host.lookups], [2, 2]);
  assert.equal(done.receipt.turnId, '8');
});

test('P456 host lost mid-submit keeps P3 verifying; an exact status lookup settles it', async t => {
  const f = fixture(t).open();
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  f.clock.online = true;
  f.host.loseSend = true;
  const result = await f.queue('submit', { operationId: 'submit', taskId, itemId: item.itemId, expectedRevision: 1 });
  assert.deepEqual([result.item.state, result.receipt], ['submitted', undefined]);
  const detail = await f.rpc('get', { taskId });
  assert.equal(detail.task.state, 'verifying');
  assert.equal(detail.task.latestCommand.commandId, result.item.commandId);
  f.host.loseSend = false;
  f.host.lookupPhase = 'running';
  const settled = await f.commands.status(scope, { taskId, commandId: result.item.commandId,
    requestId: detail.task.latestCommand.requestId }, f.sources, f.lookup);
  assert.equal(settled.phase, 'running');
  assert.equal((await f.rpc('get', { taskId })).task.state, 'running');
  assert.deepEqual([f.host.sends, f.host.lookups], [1, 1]);
  // Replay of the unknown outcome returns the stored response, never sends again.
  assert.deepEqual(await f.queue('submit', { operationId: 'submit', taskId, itemId: item.itemId, expectedRevision: 1 }), result);
  assert.equal(f.host.sends, 1);
});

for (const resume of ['same-operation', 'claimed-revision', 'withdraw']) {
  test(`P456 SIGKILL between claim and consume: ${resume}`, async t => {
    const { open, path } = fixture(t);
    const child = spawnSync(process.execPath, [fixturePath, 'crash-consume', path], { encoding: 'utf8', timeout: 20000 });
    assert.ifError(child.error);
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    const { taskId, revision, item } = JSON.parse(child.stdout.split('\n')[0]);
    const f = open();
    const head = f.service.queue.head(owner, taskId, item.itemId);
    assert.deepEqual([head.state, head.queueRevision], ['claimed', 2]);
    assert.equal(f.count('task_commands'), 0);
    assert.equal((await f.rpc('get', { taskId })).task.revision, revision);
    const list = await f.queue('list', { taskId });
    assert.deepEqual(list.items.map(i => [i.state, i.reason]), [['claimed', 'await-host']]);
    // A claim blocks direct appends until it is consumed or withdrawn.
    await assert.rejects(f.rpc('message', { taskId, operationId: 'append', messageIds: ['next'], expectedRevision: revision }),
      { code: 'dsh/target-changed' });
    if (resume === 'withdraw') {
      const out = await f.queue('withdraw', { operationId: 'w', taskId, itemId: item.itemId, expectedRevision: 2 });
      assert.equal(out.item.state, 'withdrawn');
      await assert.rejects(f.queue('submit', { operationId: 'submit', taskId, itemId: item.itemId, expectedRevision: 1 }),
        { code: 'dsh/target-changed' });
      assert.equal(f.host.sends, 0);
      return;
    }
    await assert.rejects(f.queue('submit', { operationId: 'fresh', taskId, itemId: item.itemId, expectedRevision: 1 }),
      { code: 'dsh/target-changed' });
    const args = resume === 'same-operation'
      ? { operationId: 'submit', taskId, itemId: item.itemId, expectedRevision: 1 }
      : { operationId: 'resume', taskId, itemId: item.itemId, expectedRevision: 2 };
    const out = await f.queue('submit', args);
    assert.deepEqual([out.item.state, out.item.queueRevision, out.receipt.phase], ['submitted', 3, 'running']);
    assert.equal(f.host.sends, 1);
    assert.deepEqual(f.queueEvents(taskId).map(e => e.queueState), ['staged', 'claimed', 'submitted']);
  });
}

test('P456 stop of an old turn does not affect a new turn', async t => {
  const f = fixture(t).open();
  const { taskId, revision } = await f.prepare();
  await f.send(taskId);
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  await f.service.queue.pause(scope, taskId, '7', f.sources);
  f.clock.online = true;
  f.host.lookupPhase = 'running';
  assert.equal((await f.queue('review', { taskId, itemId: item.itemId })).item.reason, 'stop-undelivered');
  f.host.lookupPhase = 'completed';
  assert.equal((await f.queue('review', { taskId, itemId: item.itemId })).item.reason, 'confirm');
  f.host.turn = '8';
  const out = await f.queue('submit', { operationId: 'submit', taskId, itemId: item.itemId, expectedRevision: 1 });
  assert.equal(out.receipt.turnId, '8');
  assert.equal((await f.rpc('get', { taskId })).task.state, 'running');
  // The new turn can be paused on its own.
  f.clock.online = false;
  assert.equal((await f.service.queue.pause(scope, taskId, '8', f.sources)).turnId, '8');
});

test('P456 a fresh submit on a consumed item never sends a later command (R1)', async t => {
  const f = fixture(t).open();
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  f.clock.online = true;
  f.host.phase = 'completed';
  const first = await f.queue('submit', { operationId: 's1', taskId, itemId: item.itemId, expectedRevision: 1 });
  assert.equal(first.item.state, 'submitted');
  assert.equal(f.host.sends, 1);
  // A later P3 append, deliberately not sent.
  const t1 = (await f.rpc('get', { taskId })).task.revision;
  await f.rpc('message', { operationId: 'direct', taskId, expectedRevision: t1, messageIds: ['next'] });
  const again = await f.queue('submit', { operationId: 's2', taskId, itemId: item.itemId, expectedRevision: 3 });
  assert.deepEqual([again.item.state, again.item.commandId, again.receipt], ['submitted', first.item.commandId, undefined]);
  assert.deepEqual([f.host.sends, f.host.statusCalls], [1, 0]);
  const detail = await f.rpc('get', { taskId });
  // The appended context has no command yet; the only command is the one the item created.
  assert.equal(detail.task.latestCommand.commandId, first.item.commandId);
  assert.equal(f.count('task_commands'), 1);
  assert.equal(detail.task.revision, t1 + 1);
  assert.deepEqual(await f.queue('submit', { operationId: 's1', taskId, itemId: item.itemId, expectedRevision: 1 }), first);
});

test('P456 a message reused elsewhere after staging is never consumed (R2)', async t => {
  for (const reuse of ['context', 'claimed']) {
    const f = fixture(t).open();
    const { taskId, revision } = await f.prepare();
    f.clock.online = false;
    const { item } = await f.queue('stage', stageArgs(taskId, revision));
    f.clock.online = true;
    if (reuse === 'claimed') {
      // Claim first, then the message enters another context: consume refuses inside its transaction.
      await f.service.queue.handle(scope, { action: 'claim', taskId, itemId: item.itemId, expectedRevision: 1, operationId: 'sub' }, f.sources);
    }
    const { routes: [{ routeId }] } = await f.rpc('resolve', { messageIds: ['note'] });
    await f.rpc('context/build', { routeId, messageIds: ['note'], operationId: 'other-build' });
    if (reuse === 'context') {
      assert.equal((await f.queue('list', { taskId })).items[0].reason, 'context-changed');
      const sub = await f.queue('submit', { operationId: 'sub', taskId, itemId: item.itemId, expectedRevision: 1 });
      assert.deepEqual([sub.item.state, sub.item.reason], ['staged', 'context-changed']);
    } else {
      await assert.rejects(f.queue('submit', { operationId: 'sub', taskId, itemId: item.itemId, expectedRevision: 1 }),
        { code: 'dsh/target-changed' });
      assert.equal(f.service.queue.head(owner, taskId, item.itemId).state, 'claimed');
      assert.equal((await f.queue('withdraw', { operationId: 'w', taskId, itemId: item.itemId, expectedRevision: 2 })).item.state, 'withdrawn');
    }
    assert.equal((await f.rpc('get', { taskId })).task.revision, revision);
    assert.deepEqual([f.host.sends, f.count('task_commands')], [0, 0], reuse);
  }
});

test('P456 queue event revision is the task revision at projection time', async t => {
  const f = fixture(t).open();
  const { taskId, revision } = await f.prepare();
  f.clock.online = false;
  const { item } = await f.queue('stage', stageArgs(taskId, revision));
  f.clock.online = true;
  const appended = await f.rpc('message', { operationId: 'direct', taskId, expectedRevision: revision, messageIds: ['next'] });
  assert.equal(appended.revision, revision + 1);
  const withdrawn = (await f.queue('withdraw', { operationId: 'w', taskId, itemId: item.itemId, expectedRevision: 1 })).item;
  assert.equal(withdrawn.taskRevision, revision);
  const events = await f.allEvents(taskId);
  assert.deepEqual(events.filter(e => e.kind === 'queue_item_updated').map(e => [e.queueState, e.revision]),
    [['staged', revision], ['withdrawn', revision + 1]]);
  // Revisions never go backwards along the task event stream.
  assert.ok(events.every((e, i) => i === 0 || e.revision >= events[i - 1].revision));
});

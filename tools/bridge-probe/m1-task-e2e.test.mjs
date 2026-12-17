import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { openStack } from './m1-task-stack.mjs';

const original = '  只分析日志。\n';
const follow = ' 请保留兼容。\n';
async function waitFor(check, label) {
  const until = Date.now() + 8000;
  while (!check()) {
    assert.ok(Date.now() < until, label);
    await delay(20);
  }
}
async function setup(t) {
  const s = await openStack(t);
  const { store, engine, identity, threadId, botId } = s;
  const active = () => store.getSnapshot().active;
  await waitFor(() => active()?.tasks.loaded, 'task list');
  const d = store.taskDispatch;
  const rpc = t.mock.method(store, 'taskRequest');
  const count = method => rpc.mock.calls.filter(c => c.arguments[1] === method).length;
  assert.equal(store.taskDispatchContext().threadId, threadId);
  assert.equal(s.ledger.spaces.threadScope(botId, identity.accountId, threadId), null);
  assert.equal(active().context.managedSkillSpaceId, s.spaceId);
  assert.equal(active().context.tasksExecute, true);
  async function chat(text) {
    const result = await store.sendMessage(text);
    assert.ok(result.ok, JSON.stringify(result));
    await waitFor(() => !active().streaming && !active().inFlightRequest, 'turn complete');
    const messageId = `user:${result.turnId}`;
    const actor = { threadId, botId, accountId: identity.accountId };
    assert.equal(engine.readTaskText(actor, messageId), text);
    assert.equal(engine.readTaskText({ ...actor, accountId: 'other' }, messageId), null);
    assert.equal(engine.readTaskText({ ...actor, threadId: 'other' }, messageId), null);
    await store.refreshTaskSources(store.taskDispatchContext());
    return messageId;
  }
  const first = await chat(original);
  const run = (action, route) => d.run(d.state, action, route);
  async function prepare(resume) {
    await d.start(store.taskDispatchContext());
    const source = d.state.sources.find(m => m.messageId === first);
    assert.ok(source, 'persisted user message missing');
    d.toggle(d.state, source);
    await run('resolve');
    const route = d.state.routes.find(r => resume ? r.target.sessionId === 'native' : !r.target.sessionId);
    assert.ok(route, 'missing task route');
    assert.equal(route.target.environmentRevision, 7);
    await run('build', route);
    assert.deepEqual(d.state.evidence.items.map(m => m.text), [original]);
    await run('prepare');
    await run('allow');
    assert.ok(d.state.authorized);
    return d.state.preview.taskId;
  }
  function verify(creates, texts, submissions = texts.length) {
    const { calls } = s.dsh;
    const writes = s.frames.filter(r => r.method === 'task/submit');
    const stats = { create: calls.creates.length, submit: writes.length, prompt: calls.prompts.length, effect: calls.effects.length };
    t.diagnostic(JSON.stringify(stats));
    assert.deepEqual(stats, { create: creates, submit: submissions, prompt: texts.length, effect: texts.length });
    assert.equal(s.frames.filter(r => r.method === 'task/bind').length, creates);
    assert.deepEqual(calls.prompts.map(p => p.content), texts.map(text => [{ type: 'text', text }]));
    assert.deepEqual(calls.effects, calls.prompts);
    assert.equal(new Set(calls.effects.map(e => e.requestId)).size, texts.length);
    assert.equal(new Set(s.frames.map(r => r.lease.leaseId)).size, s.frames.length);
    for (const { lease, method, args } of s.frames) {
      assert.deepEqual(lease.requestedCaps, [method]);
      assert.equal(lease.accountId, identity.accountId);
      assert.equal(lease.taskId, args.command?.taskId);
      assert.equal(args.scope.threadId, threadId);
      assert.equal(args.scope.spaceId, s.spaceId);
    }
    return writes;
  }
  function reopen(expected) {
    const writes = s.frames.filter(r => ['task/bind', 'task/submit'].includes(r.method)).map(r => r.args);
    const input = JSON.stringify({ dir: s.dir, identity, histories: [...s.dsh.histories], writes, expected, effects: s.dsh.calls.effects });
    s.afterClose(() => {
      const probe = fileURLToPath(new URL('./m1-task-reopen.mjs', import.meta.url));
      const output = execFileSync(process.execPath, [probe], { input, timeout: 15000, encoding: 'utf8' });
      t.diagnostic(`reopened ${output.trim()}`);
    });
  }
  return { ...s, active, d, chat, prepare, run, first, verify, count, reopen };
}

test('M1 unsupported file references never fall back to text-only dispatch', async t => {
  const s = await setup(t);
  const taskId = await s.prepare(true);
  await assert.rejects(s.store.taskRequest(s.active().context, 'bot/task/send', { taskId, fileReferenceIds: ['ref_one'] }),
    { code: 'capability/unavailable' });
  s.verify(0, []);
});

test('M1 double click creates and delivers once, disk replay only checks status', async t => {
  const s = await setup(t);
  await s.prepare(false);
  const button = s.d.state;
  await Promise.all([s.d.run(button, 'send'), s.d.run(button, 'send')]);
  assert.equal(s.count('bot/task/send'), 1);
  const [write] = s.verify(1, [original]);
  const { scope } = write.args;
  assert.equal(s.ledger.taskInput(scope, s.first, original).text, original);
  assert.equal(s.ledger.taskInput(scope, s.first, original.trim()), null);
  assert.equal(s.ledger.taskInput({ ...scope, spaceId: 'other' }, s.first, original), null);
  assert.equal(write.args.payload.target.sessionId, s.dsh.calls.creates[0]);
  assert.equal(s.dsh.calls.prompts[0].sessionId, s.dsh.calls.creates[0]);
  s.reopen('accepted');
});

test('M1 resume, busy before prompt, explicit reconfirmation sends only the suffix', async t => {
  const s = await setup(t);
  const { store, d, active, run } = s;
  await s.chat('明天天气如何？');
  const ambiguous = await s.chat(' B，保留兼容。\n');
  const next = await s.chat(follow);
  const taskId = await s.prepare(true);
  s.verify(0, []);
  await run('send');
  s.verify(0, [original]);
  await waitFor(() => active().tasks.queue?.loaded, 'queue');
  assert.equal((await store.stageTaskQueueItem(taskId, ambiguous)).code, 'protocol/args-invalid');
  const staged = await store.stageTaskQueueItem(taskId, next);
  assert.ok(staged.ok, JSON.stringify(staged));
  const { itemId } = staged.value;
  const review = await store.reviewTaskQueueItem(taskId, itemId);
  assert.ok(review.ok, JSON.stringify(review));
  assert.equal(review.value.reason, 'confirm');
  assert.equal(active().tasks.detail.task.needsVerification, false);
  assert.equal(active().tasks.detail.task.latestCommand.phase, 'completed');
  s.dsh.fence.externalWriters = 'busy';
  const result = await store.submitTaskQueueItem(taskId, itemId, { confirmed: true });
  assert.ok(result.ok, JSON.stringify(result));
  const refused = active().tasks.detail.task;
  assert.equal(refused.latestCommand.refusal, 'busy', JSON.stringify(refused.latestCommand));
  assert.equal(refused.latestCommand.phase, 'cancelled');
  s.verify(0, [original], 2);
  s.dsh.fence.externalWriters = 'idle';
  await d.start(store.taskDispatchContext(), refused);
  await run('build', d.state.routes[0]);
  assert.deepEqual(d.state.evidence.items.map(m => m.text), [original, follow]);
  await run('prepare');
  await run('allow');
  assert.equal(d.state.preview.taskId, taskId);
  s.verify(0, [original], 2);
  await run('send');
  const writes = s.verify(0, [original, follow], 3);
  assert.equal(new Set(writes.map(w => w.args.command.commandId)).size, 3);
  for (const w of writes) {
    assert.equal(w.args.command.taskId, taskId);
    assert.equal(w.args.payload.target.sessionId, 'native');
  }
  assert.equal(s.count('bot/task/queue/submit'), 1);
  assert.equal(s.count('bot/task/send'), 2);
  s.reopen('accepted');
});

for (const mode of ['drift', 'signature', 'lease']) test(`M1 ${mode} after confirmation blocks send`, async t => {
  const s = await setup(t);
  await s.prepare(false);
  const before = s.frames.length;
  if (mode === 'drift') s.dsh.plan.environmentRevision++;
  else s.fault.mode = mode;
  await s.run('send');
  if (mode === 'drift') {
    assert.ok(s.frames.length > before);
    assert.equal(s.frames.at(-1).response.value.items[0].environmentRevision, 8);
  } else {
    assert.ok(s.fault.hits);
    assert.equal(s.frames.length, before);
    if (mode === 'lease') assert.equal(s.fault.rejected, 'permission/denied');
  }
  assert.equal(s.count('bot/task/send'), 0);
  s.verify(0, []);
});

for (const residual of ['stopped', 'unknown']) test(`M1 lost response, reconnect only reads, explicit original status, descendants ${residual}`, async t => {
  const s = await setup(t);
  const taskId = await s.prepare(true);
  s.fault.mode = 'timeout';
  await s.run('send');
  assert.equal(s.fault.hits, 1);
  const [write] = s.verify(0, [original]);
  const { command } = write.args;
  assert.equal(write.response.value.phase, 'accepted');
  const pending = s.ledger.tasks.journal.status(command);
  assert.equal(pending.phase, 'unknown');
  const old = s.active().context;
  await s.store.reconnectActive();
  assert.notEqual(s.active().context, old);
  await s.store.openTaskDetail(taskId);
  await waitFor(() => s.active().tasks.detail?.loading === false, 'reopened detail');
  assert.equal(s.active().tasks.detail.task.needsVerification, true);
  assert.equal(s.count('bot/task/status'), 0);
  assert.equal(s.frames.some(r => r.method === 'task/status'), false);
  s.dsh.fence.descendants.set(pending.requestId, residual);
  const status = await s.store.reconcileTaskStatus(taskId, command.commandId, pending.requestId);
  const claim = s.dsh.host.resourceClaimRecords().find(r => r.requestId === pending.requestId);
  assert.equal(claim.state, residual === 'unknown' ? 'held' : 'released');
  assert.equal(status?.phase, 'completed', JSON.stringify(status));
  assert.deepEqual(s.frames.filter(r => r.method === 'task/status').map(r => r.args.command), [command]);
  assert.equal(s.count('bot/task/send'), 1);
  s.verify(0, [original]);
});


test('M1 necessary space redial during submit invalidates old response and never replays', async t => {
  const s = await setup(t);
  const taskId = await s.prepare(true);
  const old = s.active().context, button = s.d.state;
  s.fault.mode = 'redial';
  const pending = s.run('send');
  await waitFor(() => s.fault.hits === 1, 'Bridge accepted before redial');
  assert.equal(await s.store.reconnectForSpaces(s.nodeId, s.botId, { spaceId: s.spaceId, revision: 2 }), 'exhausted');
  await pending;
  assert.notEqual(s.active().context, old);
  await s.d.run(button, 'send');
  await s.store.openTaskDetail(taskId);
  await waitFor(() => s.active().tasks.detail?.loading === false, 'redial detail');
  assert.equal(s.active().tasks.detail.task.latestCommand.phase, 'unknown');
  assert.equal(s.frames.some(r => r.method === 'task/status'), false);
  assert.equal(s.count('bot/task/send'), 1);
  assert.equal(s.count('bot/task/status'), 0);
  s.verify(0, [original]);
  s.reopen('unknown');
});

test('M1 bound topic is excluded even with the managed space id', async t => {
  const s = await setup(t);
  // Inject a conflicting persisted P7 binding directly to exercise the node gate.
  s.ledger.spaces.bindThread(s.botId, s.identity.accountId, s.threadId, s.spaceId);
  await assert.rejects(s.store.taskRequest(s.active().context, 'bot/task/resolve', { messageIds: [s.first] }),
    { code: 'permission/denied' });
  assert.equal(s.frames.length, 0);
  s.verify(0, []);
});

test('M1 lost creation reply: reconnect reads only and reconciles the exact bind once', async t => {
  const s = await setup(t);
  const taskId = await s.prepare(false);
  s.fault.mode = 'bind-timeout';
  await s.run('send');
  assert.equal(s.fault.hits, 1);
  s.verify(1, []);
  const bind = s.frames.find(r => r.method === 'task/bind');
  const { command } = bind.args;
  const pending = s.ledger.tasks.journal.status(command);
  assert.equal(pending.phase, 'unknown');
  assert.equal(bind.response.value.phase, 'bound');
  await s.store.reconnectActive();
  await s.store.openTaskDetail(taskId);
  await waitFor(() => s.active().tasks.detail?.loading === false, 'reopened bind');
  const detail = s.active().tasks.detail.task;
  assert.equal(detail.needsVerification, true);
  assert.equal(s.count('bot/task/status'), 0);
  assert.equal(s.count('bot/task/send'), 1);
  const status = await s.store.reconcileTaskStatus(taskId, command.commandId, pending.requestId);
  assert.equal(status?.phase, 'bound');
  assert.equal(status.sessionId, s.dsh.calls.creates[0]);
  assert.deepEqual(s.frames.filter(r => r.method === 'task/status').map(r => r.args.command), [command]);
  assert.equal(s.count('bot/task/send'), 1);
  s.verify(1, []);
  t.diagnostic(JSON.stringify({ taskId, commandId: command.commandId, requestId: pending.requestId,
    sessionId: status.sessionId, statusCalls: s.count('bot/task/status'), sendCalls: s.count('bot/task/send'),
    before: pending.phase, after: s.ledger.tasks.journal.status(command).phase }));
});

for (const damaged of [false, 'reordered', 'missing-both', 'missing-head', 'replaced-context']) test(`M1 original command read and direct status, damage=${damaged}`, async t => {
  const s = await setup(t);
  const taskId = await s.prepare(false);
  await s.run('send');
  s.verify(1, [original]);
  const command = s.frames.find(r => r.method === 'task/submit').args.command;
  const receipt = s.ledger.tasks.journal.status(command);
  const ref = { taskId, commandId: command.commandId, requestId: receipt.requestId };
  const rpc = (method, args) => s.store.taskRequest(s.active().context, method, args);
  const db = s.ledger.tasks.db;
  const lookups = () => s.frames.filter(r => r.method === 'task/status').length;
  assert.equal(lookups(), 0);
  if (damaged) {
    const bind = s.frames.find(r => r.method === 'task/bind').args.command;
    if (damaged === 'replaced-context') {
      assert.equal(db.prepare(`UPDATE task_records SET data=json_set(data,'$.contextId','replacement')
        WHERE kind='context' AND id=(SELECT json_extract(data,'$.contextId') FROM task_records WHERE kind='command' AND id=?)`).run(command.commandId).changes, 1);
    } else if (damaged === 'missing-both') {
      assert.equal(db.prepare("DELETE FROM task_records WHERE kind='command' AND id=?").run(bind.commandId).changes, 1);
      assert.equal(db.prepare('DELETE FROM task_commands WHERE command_id=?').run(bind.commandId).changes, 1);
    } else if (damaged === 'missing-head') {
      assert.equal(db.prepare("DELETE FROM task_records WHERE kind='commandHead' AND id=?").run(taskId).changes, 1);
    } else {
      assert.equal(db.prepare("UPDATE task_records SET rowid=(SELECT max(rowid)+1 FROM task_records) WHERE kind='command' AND id=?").run(bind.commandId).changes, 1);
    }
    const code = damaged === 'replaced-context' ? 'permission/denied' : 'dsh/result-unknown';
    await assert.rejects(rpc('bot/task/status', ref), { code });
    await assert.rejects(rpc('bot/task/command/get', ref), { code });
  } else {
    const reply = await rpc('bot/task/command/get', ref);
    assert.equal(reply.taskId, taskId);
    assert.equal(reply.command.commandId, ref.commandId);
    assert.equal(reply.command.requestId, ref.requestId);
    assert.equal(reply.command.phase, receipt.phase);
  }
  for (const key of Object.keys(ref)) {
    await assert.rejects(rpc('bot/task/command/get', { ...ref, [key]: 'other' }));
  }
  assert.equal(lookups(), 0);
  assert.deepEqual(s.ledger.tasks.journal.status(command), receipt);
  s.verify(1, [original]);
  t.diagnostic(JSON.stringify({ damaged, reads: s.count('bot/task/command/get'), status: s.count('bot/task/status'), hostLookups: lookups() }));
});

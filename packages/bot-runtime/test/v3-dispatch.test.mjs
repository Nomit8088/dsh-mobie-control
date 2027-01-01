import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOT_CAP_DISPATCH_CONFIG, botMainThreadId, parseBotDispatchConfigResult, parseBotDispatchConfigRpcArgs } from '@dsh-mobile/protocol';
import { privateWritePolicy, turnIntent } from '../lib/engine/turn-intent.js';
import { fixture, args, topic, turnId, mac, win, accountId, delegation, id, authorization } from './v3-dispatch.fixture.mjs';

test('V3 dispatch: named computer delegation selects the approval tool only on an affirmative request', () => {
  for (const text of [delegation, '让 Mac mini 检查官网移动端导航。',
    '让 Mac mini 在联调工作区检查官网移动端导航，跑回归测试，再整理一份测试报告。']) {
    assert.equal(turnIntent(text), 'dispatch');
    assert.equal(privateWritePolicy(text)('bot_dsh_dispatch'), true);
  }
  for (const text of [`${delegation}先不要执行。`, `翻译这段话：${delegation}`, '让 Windows 检查代码是否可行？',
    '让 Mac mini 调整官网移动端导航，等我确认再执行。', '让 Mac mini 检查桌面窗口。',
    '让 Mac mini 在联调工作区检查官网移动端导航，等我确认再执行。',
    '让 Mac mini 在联调工作区检查官网移动端导航可以吗？', '让 Mac mini 在联调工作区检查桌面窗口。',
    '让 Mac mini 在联调工作区检查官网移动端导航的进度。', '请检查 Mac mini 有哪些工作区。']) {
    assert.equal(privateWritePolicy(text)('bot_dsh_dispatch'), false, text);
  }
});

test('V3 dispatch: one delegation, two independent roots, two barriers, lost control receipt and restart', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const ids = items.map(i => i.previewId);
  assert.deepEqual(view.items.map(row => row.dependsOn), [[], [], ids.slice(0, 2), [ids[2]]]);
  const operationId = id();
  const authorized = await f.control(view, 'authorize', { items }, operationId);
  assert.deepEqual(authorized.items.map(row => row.state), ['submitted', 'submitted', 'waiting', 'waiting']);
  assert.equal((await f.plan({ turnId, operationId })).operationRecorded, true);
  assert.equal((await f.plan({ turnId, operationId: id() })).operationRecorded, false);
  await f.control(view, 'authorize', { items }, operationId);
  await assert.rejects(f.control(view, 'pause', {}, operationId), { code: 'private/conflict' });
  assert.deepEqual(f.data.sent.map(i => i.text).sort(), ['检查兼容性', '适配移动导航'].sort());
  await f.inspect(authorized.items[0], 'completed');
  assert.equal(f.data.sent.length, 2);
  const paused = await f.control(authorized, 'pause');
  await f.inspect(authorized.items[1], 'completed');
  assert.equal(f.data.sent.length, 2);
  await f.restart();
  assert.equal(f.service.latestPendingPreview(f.session, topic).previewId, ids[3]);
  assert.equal((await f.plan()).paused, true);
  const resumed = await f.control(paused, 'resume');
  assert.equal(resumed.items[2].state, 'submitted');
  await new Promise(resolve => setImmediate(resolve));
  await f.inspect(resumed.items[2], 'completed');
  assert.equal((await f.plan()).items[3].state, 'submitted');
  assert.deepEqual(f.data.sent.slice(2).map(i => i.text), ['回归验证', '整理报告']);
  assert.equal(new Set(f.data.sent.map(i => i.bound.sendRequestId)).size, 4);
  assert.equal(f.data.opened.length, 3);
});

test('V3 同题跨电脑回执不能混用工作台引用、派发号和执行号', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const authorized = await f.control(view, 'authorize', { items: items.slice(0, 2) });
  await new Promise(resolve => setImmediate(resolve));
  const { task: first } = await f.inspect(authorized.items[0]);
  const { task: other } = await f.inspect(authorized.items[1]);
  const resolve = args => f.service.rpc(f.session, 'bot/private/resolve', { ...topic, ...args }, new AbortController().signal);
  const workbench = { kind: 'workbench', ref: first.workbenchRef };
  assert.equal((await resolve(workbench)).hostId, mac);
  assert.equal((await resolve({ ...workbench, attemptId: first.attemptId, dispatchId: first.dispatchId })).sessionId, first.boundSessionId);
  assert.equal((await resolve({ kind: 'navigate', ref: other.dispatchId })).id, other.dispatchId);
  for (const mixed of [
    { ...workbench, attemptId: other.attemptId },
    { ...workbench, dispatchId: other.dispatchId },
    { ...workbench, ref: 'unrelated', attemptId: first.attemptId },
    { kind: 'navigate', ref: first.dispatchId, attemptId: other.attemptId },
    { kind: 'navigate', ref: first.attemptId, dispatchId: other.dispatchId },
  ]) await assert.rejects(resolve(mixed), { code: 'confirm/not-found' });
  assert.equal(f.data.sent.length, 2);
});

test('V3 dispatch: exact selection, edited instruction, stale control, concurrent device, withdrawal and cancellation', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const { previewId, expectedRevision } = items[0];
  const revised = await f.rpc('revise', { operationId: id(), previewId, expectedRevision, instruction: '精确的修改\n  第二行' });
  const stale = { items: [items[1], items[0]] };
  await assert.rejects(f.control(view, 'authorize', stale), { code: 'private/stale' });
  const now = await f.plan();
  await assert.rejects(f.control(now, 'authorize', stale), { code: 'confirm/mismatch' });
  assert.deepEqual(await f.plan(), now);
  await assert.rejects(f.rpc('confirm', { ...authorization(revised.preview), scope: 'session', operationId: id() }), { code: 'confirm/mismatch' });
  const approval = { items: [authorization(revised.preview), items[3]] };
  const race = await Promise.allSettled([f.control(now, 'authorize', approval),
    f.control(now, 'authorize', approval, id(), { ...f.session, deviceId: 'dev2' })]);
  assert.deepEqual(race.map(r => r.status), ['fulfilled', 'rejected']);
  const selected = await f.plan();
  assert.deepEqual(selected.items.map(r => r.state), ['submitted', 'pending', 'pending', 'waiting']);
  assert.equal(f.data.sent[0].text, revised.preview.instruction);
  assert.equal((await f.rpc('preview', { previewId })).preview.instruction, revised.preview.instruction);
  const withdrawn = await f.control(selected, 'withdraw', { previewIds: [items[3].previewId] });
  assert.equal(withdrawn.items[3].state, 'pending');
  const cancelled = await f.control(withdrawn, 'cancel', { previewIds: items.slice(1).map(i => i.previewId) });
  assert.deepEqual(cancelled.items.map(i => i.state), ['submitted', 'cancelled', 'cancelled', 'cancelled']);
  await f.inspect(selected.items[0], 'completed');
  assert.equal(f.data.sent.length, 1);
});

test('V3 dispatch: unknown receipt blocks dependents, restart inspects the same request, no dispatch on a different device or after revocation', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  f.data.lost = args.instruction;
  const dispatched = await f.control(view, 'authorize', { items });
  await new Promise(resolve => setImmediate(resolve));
  await f.inspect(dispatched.items[1], 'completed');
  assert.equal(f.service.tasksForRecords(f.session, topic).find(i => i.attemptId === dispatched.items[0].attemptId).delivery, 'unknown');
  await f.restart();
  f.data.time += 650_000;
  f.service.tick([]);
  f.data.time += 16_000;
  f.service.tick([{ session: f.session, closed: false }]);
  assert.equal(f.data.inspected.length, 1);
  assert.equal(f.data.sent.length, 2);
  f.data.time += 16_000;
  f.session.leaseExpiresAt += 1_000_000;
  f.data.states.set(dispatched.items[0].attemptId, 'completed');
  f.service.tick([{ session: { ...f.session, deviceId: 'dev2' }, closed: false }]);
  assert.equal(f.data.inspected.length, 1);
  f.data.time += 16_000;
  f.service.tick([{ session: f.session, closed: false }]);
  await new Promise(resolve => setImmediate(resolve));
  const recovered = await f.plan();
  assert.equal(recovered.items[2].state, 'submitted');
  assert.equal(f.data.inspected.at(-1).sendRequestId, f.data.sent.find(i => i.text === args.instruction).bound.sendRequestId);
  assert.equal(f.data.sent.length, 3);
  f.data.visible.delete(mac);
  await f.inspect(recovered.items[2], 'completed');
  await assert.rejects(f.plan(), { code: 'permission/denied' });
  assert.equal(f.data.sent.length, 3);
});

test('V3 dispatch: no partial card, capability fallback, invalid DAG, cross-topic isolation and failed dependency', async t => {
  const f = fixture(t);
  assert.equal((await f.issue({ ...args, additionalItems: [{ ...args.additionalItems[0], dependsOn: [2] }] })).ok, false);
  f.data.fail = 'report';
  assert.equal((await f.issue()).ok, false);
  assert.deepEqual((await f.plan()).items, []);
  f.data.fail = undefined;
  const { view, items } = await f.prepare();
  const old = { ...f.session, context: { ...f.session.context, negotiatedCaps: [BOT_CAP_DISPATCH_CONFIG] } };
  await assert.rejects(f.plan({ turnId }, old), { code: 'capability/unavailable' });
  assert.equal(f.service.latestPendingPreview(old, topic), null);
  assert.deepEqual((await f.plan({ turnId }, { ...f.session, botId: 'bot_b' })).items, []);
  await assert.rejects(f.plan({ previewId: items[0].previewId, threadId: botMainThreadId('bot_b', accountId) }), { code: 'confirm/not-found' });
  const dispatched = await f.control(view, 'authorize', { items });
  await new Promise(resolve => setImmediate(resolve));
  await f.inspect(dispatched.items[0], 'failed');
  await f.inspect(dispatched.items[1], 'completed');
  assert.equal(f.data.sent.length, 2);
  assert.equal(parseBotDispatchConfigResult('bot/dispatch/plan', { ...view, items: [...view.items].reverse() }), null);
  assert.equal(parseBotDispatchConfigRpcArgs('bot/dispatch/control', { ...topic, operationId: id(), turnId, expectedRevision: 1,
    action: 'authorize', items: [items[0], items[0]] }), null);
  assert.equal(parseBotDispatchConfigRpcArgs('bot/dispatch/revise', { ...topic, operationId: id(), expectedRevision: 1,
    previewId: items[0].previewId, instruction: 'edit', pick: { provider: 'test', model: 'a' } }), null);
});

test('V3 单机清单按原执行核实，独立回执不冒充计划成员', async t => {
  const f = fixture(t);
  const { additionalItems, ...single } = args;
  await f.issue(single);
  const { preview } = await f.rpc('preview', { previewId: f.data.hints[0].previewId });
  const { task } = await f.rpc('confirm', { ...authorization(preview), scope: 'session', operationId: id() });
  const read = f.dsh.observeSessionTimeline;
  f.dsh.observeSessionTimeline = undefined;
  assert.equal((await f.inspect(task, 'completed')).task.goalVerified, undefined);
  f.dsh.observeSessionTimeline = read;
  const result = await f.inspect(task);
  assert.equal(result.task.planMember, undefined);
  assert.equal(result.task.goalVerified, true);
  assert.ok(parseBotDispatchConfigResult('bot/dispatch/inspect', result));
  const [record] = f.service.tasksForRecords(f.session, topic);
  assert.equal(record.goalVerified, true);
  for (const invalid of [{ taskId: undefined }, { freshness: 'stale' }, { verification: 'pending' }, { result: 'running' }]) {
    assert.equal(parseBotDispatchConfigResult('bot/dispatch/inspect', { ...result, task: { ...record, ...invalid } }), null);
  }
  f.session.context.dispatchPlan = false;
  assert.equal(f.service.tasksForRecords(f.session, topic)[0].goalVerified, undefined);
});

test('V3 dispatch: a normal reply with no verified completed checklist cannot release dependent work', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const { items: [a, b] } = await f.control(view, 'authorize', { items });
  await new Promise(resolve => setImmediate(resolve));
  const read = f.dsh.observeSessionTimeline;
  assert.equal((await f.inspect(a, 'completed')).task.goalVerified, true);
  f.dsh.observeSessionTimeline = undefined;
  const receipt = (await f.inspect(b, 'completed')).task;
  assert.equal(receipt.planMember, true);
  assert.equal(receipt.goalVerified, undefined);
  assert.equal(f.data.sent.length, 2);
  f.dsh.observeSessionTimeline = async (...args) => {
    const observation = await read(...args);
    observation.summary.evidence.requestId = 'previous_request';
    return observation;
  };
  await f.inspect(b);
  assert.equal(f.data.sent.length, 2);
  f.dsh.observeSessionTimeline = read;
  assert.equal((await f.inspect(b)).task.goalVerified, true);
  assert.equal((await f.plan()).items[2].state, 'submitted');
});

test('V3 dispatch: after restart a paused plan still observes its submitted work, with no waiting grants', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const plan = await f.control(view, 'authorize', { items: items.slice(0, 1) });
  await f.control(plan, 'pause');
  await f.restart();
  assert.equal(f.service.tasksForRecords(f.session, topic)[0].freshness, 'stale');
  f.data.states.set(plan.items[0].attemptId, 'completed');
  f.service.tick([{ session: f.session, closed: false }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.service.tasksForRecords(f.session, topic)[0].goalVerified, true);
  assert.equal(f.data.sent.length, 1);
});

test('V3 dispatch: a lost create receipt recovered before send clears both locks without replay', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  f.dsh.configOpen = async () => { throw Error('lost create reply'); };
  const { items: [row] } = await f.control(view, 'authorize', { items: [items[0]] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.locks().length, 1);
  await f.restart();
  f.dsh.configInspect = async () => ({ delivery: 'created', verification: 'pending', sessionId: 'created_only',
    revision: 2, observedAt: ++f.data.time });
  const result = await f.inspect(row);
  assert.equal(result.task.result, 'not_sent');
  assert.equal(f.locks().length, 0);
  await f.restart();
  assert.equal(f.locks().length + f.data.sent.length, 0);
});

test('V3 dispatch: only the current original attempt receives fresh weighted Timeline progress', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const { items: [row] } = await f.control(view, 'authorize', { items: [items[0]] });
  await new Promise(resolve => setImmediate(resolve));
  const observation = { attemptId: row.attemptId, taskId: 'task1', freshness: 'fresh', truncated: false };
  f.dsh.observeSessionTimeline = async (_, hostId, sessionId) => ({ ...observation, summary: {
    ...observation, sessionId, treeId: 'tree1', status: 'active', observedAt: ++f.data.time,
    evidence: { requestId: f.data.sent[0].bound.sendRequestId, runId: `run_${row.attemptId}`, revision: 6, completed: false },
    totalUnits: 8, completedUnits: 2, weightedProgress: 6740,
  } });
  const first = await f.inspect(row);
  assert.equal(first.task.taskId, 'task1');
  assert.ok(first.task.progress.observedAt <= first.task.updatedAt);
  assert.equal(first.task.progress.weightedProgress, 6740);
  assert.equal((await f.inspect(row)).task.revision, first.task.revision);
  observation.attemptId = 'later-attempt';
  assert.equal((await f.inspect(row)).task.progress, undefined);
  observation.attemptId = row.attemptId;
  observation.freshness = 'stale';
  assert.equal((await f.inspect(row)).task.progress, undefined);
});

test('V3 dispatch: pending index is private, read-only and never treats waiting grants as new approvals', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const page = await f.rpc('plans', {});
  assert.equal(page.entries.length, 4);
  assert.deepEqual(page.entries.map(i => i.previewId), items.map(i => i.previewId).reverse());
  assert.ok(page.entries.every(i => i.turnId === turnId && i.state === 'pending' && i.originRevision > 0));
  await assert.rejects(f.rpc('plans', { cursor: 'unrelated' }), { code: 'private/stale' });
  assert.deepEqual((await f.rpc('plans', {}, { ...f.session, botId: 'bot_c' })).entries, []);
  assert.equal(f.data.opened.length + f.data.sent.length + f.data.inspected.length, 0);
  await f.control(view, 'authorize', { items });
  const waiting = await f.rpc('plans', {});
  assert.deepEqual(waiting.entries.map(i => i.state), ['waiting', 'waiting']);
  f.data.visible.delete(win);
  assert.deepEqual((await f.rpc('plans', {})).entries, []);
  assert.equal(f.service.latestPendingPreview(f.session, topic), null);
  assert.equal(f.service.pendingContextSummary(f.session, topic), undefined);
  await assert.rejects(f.rpc('preview', { previewId: items[3].previewId }), { code: 'permission/denied' });
  assert.equal(f.data.inspected.length, 0);
});

test('V3 dispatch: an out-of-order success cannot release a failed barrier or overwrite a newer inspection', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const { items: [first, second] } = await f.control(view, 'authorize', { items });
  await new Promise(resolve => setImmediate(resolve));
  await f.inspect(second, 'completed');
  const inspect = f.dsh.configInspect, earlier = Promise.withResolvers();
  f.dsh.configInspect = async (...args) => {
    const result = await inspect(...args);
    await earlier.promise;
    return result;
  };
  const delayed = f.inspect(first, 'completed');
  f.dsh.configInspect = inspect;
  const last = await f.inspect(first, 'failed');
  earlier.resolve();
  const stale = await delayed;
  assert.equal(stale.task.result, 'failed');
  assert.equal(stale.task.revision, last.task.revision);
  assert.equal(f.data.sent.length, 2);
  assert.equal((await f.plan()).items[2].state, 'waiting');
});

test('V3 dispatch: registration or policy drift after approval cannot authorize a new dependent session', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const selected = await f.control(view, 'authorize', { items });
  await new Promise(resolve => setImmediate(resolve));
  await f.inspect(selected.items[0], 'completed');
  const paused = await f.control(selected, 'pause');
  await f.inspect(selected.items[1], 'completed');
  const newDevice = { ...f.session, registrationId: 'other' };
  const resumed = await f.control(paused, 'resume', {}, id(), newDevice);
  assert.equal(resumed.items[2].state, 'waiting');
  f.data.policy++;
  f.service.tick([{ closed: false, session: f.session }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.data.opened.length, 1);
  assert.equal(f.data.sent.length, 2);
  const withdrawn = await f.control(resumed, 'withdraw', { previewIds: [items[2].previewId, items[3].previewId] });
  assert.deepEqual(withdrawn.items.map(i => i.state), ['submitted', 'submitted', 'pending', 'pending']);
  await f.restart();
  f.service.tick([{ closed: false, session: f.session }]);
  assert.equal(f.data.sent.length, 2);
});

test('V3 dispatch: no inspector can overtake the in-flight claim, drain and restart do not resend', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const opening = Promise.withResolvers();
  const original = f.dsh.configOpen;
  f.dsh.configOpen = async (...args) => {
    const opened = await original(...args);
    await opening.promise;
    return opened;
  };
  const submitted = await f.control(view, 'authorize', { items: [items[0]] });
  assert.equal(f.service.hasActiveWork, true);
  const pending = await f.inspect(submitted.items[0]);
  assert.equal(pending.task.delivery, 'creating');
  assert.equal(f.data.inspected.length, 0);
  const closing = f.service.close();
  opening.resolve();
  await closing;
  assert.equal(f.service.hasActiveWork, false);
  await f.restart();
  assert.equal(f.data.sent.length, 0);
  assert.equal(f.data.opened.length, 1);
  assert.equal((await f.plan()).items[0].attemptId, submitted.items[0].attemptId);
});

test('V3 dispatch: no spending a saved grant after its original login deadline, even with a renewed lease', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const sent = await f.control(view, 'authorize', { items });
  await new Promise(resolve => setImmediate(resolve));
  await f.inspect(sent.items[0], 'completed');
  f.data.states.set(sent.items[1].attemptId, 'completed');
  await f.restart();
  f.data.time = f.session.loginAbsoluteExpiresAt + 1;
  const renewed = { ...f.session, leaseExpiresAt: f.data.time + 1_000_000, loginAbsoluteExpiresAt: f.data.time + 2_000_000 };
  f.service.tick([{ closed: false, session: renewed }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await f.plan({ turnId }, renewed)).items.map(i => i.state), ['submitted', 'submitted', 'expired', 'expired']);
  assert.deepEqual((await f.rpc('plans', {}, renewed)).entries, []);
  assert.equal(f.data.sent.length, 2);
  assert.equal(f.data.inspected.length, 1);
});

test('V3 dispatch: renewed authentication must match original device, login, binding and grant', async t => {
  const f = fixture(t), { view, items } = await f.prepare();
  const sent = await f.control(view, 'authorize', { items });
  await new Promise(resolve => setImmediate(resolve));
  f.data.states.set(sent.items[0].attemptId, 'completed');
  f.data.states.set(sent.items[1].attemptId, 'completed');
  await f.restart();
  for (const patch of [{ loginSessionId: 's2' }, { deviceKeyFingerprint: 'other' }, { bindingId: 'changed' },
    { authEpoch: { ...f.session.authEpoch, registration: 2 } }, { context: { ...f.session.context, dshDispatch: false } },
    { scope: { ...f.session.scope, permissions: { dshDispatch: false } } }]) {
    f.data.time += 16_000;
    f.service.tick([{ closed: false, session: { ...f.session, ...patch } }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.data.inspected.length, 0);
    assert.equal(f.data.sent.length, 2);
  }
  f.data.time += 16_000;
  f.service.tick([{ closed: false, session: { ...f.session, leaseId: 'new' } }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.data.inspected.length, 2);
  assert.equal(f.data.sent.length, 3);
});

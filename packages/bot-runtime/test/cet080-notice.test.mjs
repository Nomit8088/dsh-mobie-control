import assert from 'node:assert/strict';
import test from 'node:test';
import { decideWorkNotice } from '../lib/work-notice.js';

const preferences = ['important', 'milestones', 'finish'];
function record(binding = {}) {
  return { binding: { nodeId: 'node', accountId: 'owner', botId: 'bot', spaceId: null, threadId: 'origin',
    authority: 'jobs', originalId: 'job', hostId: 'host', grantEpoch: 3, requestId: 'request', sessionId: 'session',
    requirement: 2, attemptId: 'attempt', runId: 'run', ...binding }, title: 'private', assignedAt: 100, activity: [100],
    observedAt: 100, sequence: 7, canonical: true, freshness: 'current', pending: false, events: [] };
}
function add(row, kind, fields, at = row.observedAt + 1) {
  row.observedAt = at;
  row.activity.push(at);
  const event = { binding: { ...row.binding }, id: kind, at, observedAt: at, kind, ...fields };
  row.events.push(event);
  return { binding: { ...row.binding }, sequence: row.sequence, eventId: event.id };
}
function quiet(row, hint, now = row.observedAt) {
  for (const mode of preferences) assert.equal(decideWorkNotice(row, hint, mode, now), undefined);
}

test('W5 原协调请求可证实本轮失败，异号、缺号、历史补录或冲突静默', () => {
  const row = record({ authority: 'coord' });
  delete row.binding.requirement;
  delete row.binding.attemptId;
  delete row.pending;
  const hint = add(row, 'run', { state: 'failed' });
  for (const mode of preferences) assert.deepEqual(decideWorkNotice(row, hint, mode, 101),
    { kind: 'failure', eventId: 'run', at: 101 });
  for (const key of ['originalId', 'hostId', 'sessionId', 'requestId', 'runId']) {
    const other = structuredClone(row);
    other.events[0].binding[key] = 'different';
    quiet(other, hint);
    const missing = record({ authority: 'coord', requirement: undefined, attemptId: undefined, [key]: '' });
    quiet(missing, add(missing, 'run', { state: 'failed' }));
  }
  for (const patch of [{ historical: true }, { sequence: 6 }, { sequence: 8 }, { eventId: 'other' }]) quiet(row, { ...hint, ...patch });
  for (const patch of [{ canonical: false }, { freshness: 'stale' }, { freshness: 'offline' }]) quiet({ ...row, ...patch }, hint);
  quiet(row, hint, 100);
  add(row, 'run', { state: 'running', id: 'reopened' });
  quiet(row, hint);
});

test('W5 模拟时钟推进七天不推断失败，取消、中断、结束、检查失败与执行结果分别核对', () => {
  for (const state of ['accepted', 'running', 'unknown', 'cancelled', 'interrupted', 'ended']) {
    const row = record(), hint = add(row, 'run', { state });
    for (const delay of [0, 60_000, 7 * 86_400_000]) quiet(row, hint, row.observedAt + delay);
    quiet(row, add(row, 'check', { passed: false }));
    const result = add(row, 'result', { success: false });
    if (state === 'ended') assert.deepEqual(decideWorkNotice(row, result, 'finish', 103),
      { kind: 'failure', eventId: 'result', at: 103 });
    else quiet(row, result);
  }
  const row = record();
  const hint = add(row, 'run', { state: 'failed' });
  add(row, 'result', { success: true });
  quiet(row, hint);
});

test('W5 迟到的失败证据只可用于原尝试，缺版来源不能借协调例外发提醒', () => {
  const row = record(), hint = add(row, 'run', { state: 'failed', observedAt: 500 });
  quiet(row, hint, 500);
  row.observedAt = 500;
  assert.deepEqual(decideWorkNotice(row, hint, 'important', 500), { kind: 'failure', eventId: 'run', at: 101 });
  const next = record({ attemptId: 'retry' });
  add(next, 'run', { state: 'running' });
  quiet(next, hint, 500);
  for (const patch of [{ requirement: undefined }, { attemptId: undefined }, { requirement: undefined, attemptId: undefined }]) {
    const incomplete = record(patch);
    quiet(incomplete, add(incomplete, 'run', { state: 'failed' }));
  }
});

test('W5 只在明确要求阶段提醒时报告核实的里程碑，普通事件、截断和冲突静默', () => {
  const row = record();
  quiet(row, add(row, 'run', { state: 'running' }));
  quiet(row, { ...add(row, 'step', { text: '已完成' }), stageId: 'stage' });
  const check = add(row, 'check', { passed: true });
  quiet(row, check);
  quiet(row, { ...check, stageId: ' ' });
  const stage = { ...check, stageId: 'build' };
  for (const mode of ['finish', 'important']) assert.equal(decideWorkNotice(row, stage, mode, 103), undefined);
  assert.deepEqual(decideWorkNotice(row, stage, 'milestones', 103),
    { kind: 'milestone', eventId: 'check', stageId: 'build', at: 103 });
  const list = { ...add(row, 'checklist', { total: 2, passed: 2, truncated: false }), stageId: 'test' };
  quiet(row, stage);
  assert.deepEqual(decideWorkNotice(row, list, 'milestones', 104),
    { kind: 'milestone', eventId: 'checklist', stageId: 'test', at: 104 });
  for (const patch of [{ truncated: true }, { passed: 1 }, { passed: 0, total: 0 }]) {
    const invalid = structuredClone(row);
    Object.assign(invalid.events.at(-1), patch);
    quiet(invalid, list);
  }
  add(row, 'checklist', { id: 'conflict', total: 2, passed: 1, truncated: false }, 104);
  quiet(row, list);
});

test('W5 本人待处理优先，原生已提醒、过期、错人、错版和同刻多卡均不另发', () => {
  const row = record();
  row.pending = true;
  add(row, 'run', { state: 'running' });
  const stage = { ...add(row, 'check', { passed: true }), stageId: 'build' };
  const card = { cardId: 'card', revision: row.sequence, owner: row.binding.accountId,
    open: true, expiresAt: 200, label: '待回答原问题' };
  const hint = add(row, 'approval', card);
  quiet({ ...row, observedAt: 102 }, stage, 199);
  for (const trigger of [stage, hint]) {
    for (const mode of preferences) assert.deepEqual(decideWorkNotice(row, trigger, mode, 199),
      { kind: 'pending', eventId: 'approval', at: 103, expiresAt: 200 });
    quiet(row, { ...trigger, nativeApproval: true }, 199);
    quiet(row, trigger, 200);
  }
  for (const patch of [{ cardId: '' }, { owner: 'other' }, { revision: 6 }, { open: false }]) {
    const invalid = structuredClone(row);
    Object.assign(invalid.events.at(-1), patch);
    quiet(invalid, stage);
    quiet(invalid, hint);
  }
  add(row, 'approval', { ...card, id: 'ambiguous', cardId: 'other' }, 103);
  quiet(row, hint);
});

test('W5 完成只认本版完整证据，晚到提示、重开、换尝试及重复事件不能升级为完成', () => {
  const row = record({ dispatchId: 'dispatch' });
  row.required = { checks: ['check'], deliveries: ['declared'] };
  add(row, 'run', { state: 'ended' });
  add(row, 'check', { passed: true });
  add(row, 'declared', { file: { seq: 1, index: 0, version: 'v2' } });
  const result = add(row, 'result', { success: true });
  quiet(row, result);
  const hint = add(row, 'final', { ...row.required, resultId: 'result' });
  quiet(row, result);
  for (const mode of preferences) assert.deepEqual(decideWorkNotice(row, hint, mode, 105),
    { kind: 'final', eventId: 'final', at: 105 });
  for (const key of Object.keys(row.binding)) {
    const value = row.binding[key];
    quiet(row, { ...hint, binding: { ...row.binding, [key]: typeof value === 'number' ? value + 1 : 'other' } });
  }
  for (const change of [r => r.sequence++, r => { r.pending = true; }, r => { delete r.required; },
    r => r.events.splice(1, 1), r => r.events.splice(2, 1), r => { r.events.at(-1).resultId = 'wrong'; },
    r => add(r, 'step', { text: '重新检查' }), r => add(r, 'check', { passed: false }),
    r => add(r, 'run', { state: 'running', id: 'reopened' })]) {
    const changed = structuredClone(row);
    change(changed);
    quiet(changed, hint);
  }
});

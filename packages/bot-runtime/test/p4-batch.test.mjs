import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { CoordLedger } from '../lib/coord-ledger.js';

// Synthetic evidence at the ledger boundary. No production host is assumed to emit stages or goal completion.
const owner = { nodeId: `bn_${'1'.repeat(32)}`, accountId: 'a', botId: 'bot_research', spaceId: 'p', threadId: 't' };
const view = { ...owner, visible: () => true };
const stage = { kind: 'milestone', revision: 1, stageId: 'stage1', runId: 'runA', evidenceRef: 'proofA',
  summary: '已定位原因，下一步验证修复', at: 200 };
const approval = { kind: 'pending', pending: 'approval', revision: 1, summary: '等待本人审批', at: 200 };
const attention = 'bot/task-attention';
const milestone = 'bot/task-milestone';

function fixture(t, second = {}, path = ':memory:') {
  let db;
  function open() {
    db?.close();
    db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys=ON');
    return new CoordLedger(db);
  }
  const ledger = open();
  t.after(() => db.close());
  const add = (requestId, overrides = {}) => ledger.start({ ...owner, requestId, route: 'ordinary', sourceMessageId: 'm1',
    auth: { hostId: 'h', sessionId: 's', grantEpoch: 1, switchRevision: 1 }, ...overrides },
  { revision: 0, kind: 'progress', delivery: 'accepted', summary: '已受理', at: 100 });
  const a = add('a'), b = add('b', second);
  return { ledger, a, b, add, open };
}

function append(ledger, item, fact) {
  assert.equal(ledger.append(item, fact), true);
}

function writeBatch({ ledger, a, b }, first, decision = approval) {
  assert.equal(ledger.row(a).goalId, ledger.row(b).goalId);
  const facts = [[a, stage], [b, decision]];
  if (first === '审批') facts.reverse();
  ledger.atomic(() => {
    for (const [item, fact] of facts) append(ledger, item, fact);
  });
  const goalId = ledger.row(a).goalId;
  const { events } = ledger.events(view, { goalId, afterSeq: 2 }, 1800);
  assert.deepEqual(events.map(e => [e.itemId, e.kind, e.summary, e.occurredAt]),
    facts.map(([item, fact]) => [item, fact.kind, fact.summary, 200]));
  assert.equal(new Set(events.map(e => e.eventId)).size, 2);
  assert.equal(ledger.get(view, goalId, 1800).goal.completedAt, undefined);
  return events;
}

const kinds = ledger => ledger.due(1800).map(r => r.kind).sort();
for (const first of ['阶段', '审批']) {
  test(`T08 同一目标同一事务跨事项，${first}先写，两条证据只提醒本人审批`, t => {
    const f = fixture(t);
    writeBatch(f, first);
    assert.deepEqual(kinds(f.ledger), [attention]);
    assert.equal(f.ledger.due(1800)[0].itemId, f.b);
  });

  test(`T08 同批已有正式工作台审批，${first}先写，Bot 不重复提醒`, t => {
    const f = fixture(t);
    writeBatch(f, first, { ...approval, nativeApproval: true });
    assert.deepEqual(kinds(f.ledger), []);
  });

  test(`T08 同目标同毫秒但分属两个事务，${first}先写，独立提醒均保留`, t => {
    const { ledger, a, b } = fixture(t);
    const writes = [[a, stage], [b, approval]];
    if (first === '审批') writes.reverse();
    for (const [item, fact] of writes) ledger.atomic(() => append(ledger, item, fact));
    assert.deepEqual(kinds(ledger), [attention, milestone]);
  });
}

for (const [name, second] of [['异目标', { sourceMessageId: 'm2' }], ['异账号', { accountId: 'other' }],
  ['不同机器人', { botId: 'bot_other' }], ['异话题', { threadId: 'other' }]]) {
  test(`T08 同批${name}不合并`, t => {
    const { ledger, a, b } = fixture(t, second);
    assert.notEqual(ledger.row(a).goalId, ledger.row(b).goalId);
    ledger.atomic(() => { append(ledger, a, stage); append(ledger, b, approval); });
    assert.deepEqual(kinds(ledger), [attention, milestone]);
  });
}

test('T08 同目标同批两个独立审批各自提醒，处理其中一个不吞另一个', t => {
  const { ledger, a, b } = fixture(t);
  ledger.atomic(() => { append(ledger, a, approval); append(ledger, b, approval); });
  assert.deepEqual(kinds(ledger), [attention, attention]);
  const before = ledger.due(1800);
  assert.equal(new Set(before.map(r => r.eventId)).size, 2);
  append(ledger, a, { kind: 'closed', revision: 2, pending: 'none', at: 1900, summary: '审批已关闭' });
  assert.deepEqual(ledger.due(2000), before.filter(r => r.itemId === b));
});

test('T08 同批历史补录静默且不抑制实时事项', t => {
  const { ledger, a, b, add } = fixture(t);
  const c = add('c');
  ledger.atomic(() => {
    append(ledger, a, stage);
    append(ledger, b, { ...approval, historical: true });
    append(ledger, c, { ...stage, historical: true });
  });
  assert.deepEqual(kinds(ledger), [milestone]);
  assert.equal(ledger.due(1800)[0].itemId, a);
  assert.equal(ledger.events(view, { goalId: ledger.row(a).goalId, afterSeq: 3 }, 1800).events.length, 3);
});

test('T08 终态覆盖未发阶段，只有全部事项终态才产生一条结果提醒', t => {
  const { ledger, a, b } = fixture(t);
  const final = { kind: 'final', execution: 'succeeded', evidenceRef: 'proof', summary: '已验证目标', at: 250 };
  append(ledger, a, stage);
  append(ledger, b, { ...final, runId: 'runB', revision: 1 });
  assert.deepEqual(ledger.due(251), []);
  append(ledger, a, { ...final, revision: 2, runId: 'runA', at: 300 });
  assert.deepEqual(kinds(ledger), ['bot/task-result']);
  assert.equal(ledger.get(view, ledger.row(a).goalId, 1800).goal.completedAt, 300);
});

test('T08 回滚的审批不能影响同一目标的下一批阶段', t => {
  const { ledger, a, b } = fixture(t);
  const rollback = () => assert.throws(() => ledger.atomic(() => {
    append(ledger, b, approval);
    throw Error('rollback');
  }), /rollback/);
  rollback();
  ledger.atomic(() => {
    rollback(); // Rollback to a nested savepoint must also discard its approval priority.
    append(ledger, a, stage);
  });
  assert.equal(ledger.row(b).pending, 'none');
  assert.deepEqual(kinds(ledger), [milestone]);
});

test('T08 关闭重开 SQLite 后只重试原审批 ID，阶段不复活，两条事实保持不变', t => {
  const dir = mkdtempSync(join(tmpdir(), 'p4-batch-'));
  const f = fixture(t, {}, join(dir, 'coord.sqlite'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = writeBatch(f, '阶段');
  const goalId = f.ledger.row(f.a).goalId;
  const [attempt] = f.ledger.due(250);
  assert.equal(attempt.kind, attention);
  assert.equal(f.ledger.report(attempt, 'pending', 2100), true);
  const reopened = f.open();
  assert.deepEqual(reopened.due(2099), []);
  const [retry] = reopened.due(2100);
  assert.deepEqual(reopened.due(2100).map(r => r.eventId), [attempt.eventId]);
  assert.equal(retry.attempts, 1);
  assert.equal(reopened.report(attempt, 'sent', 0), false);
  assert.equal(reopened.report(retry, 'sent', 0), true);
  const settled = f.open();
  assert.equal(settled.append(f.a, stage), false);
  assert.equal(settled.append(f.b, approval), false);
  assert.deepEqual(settled.due(2200), []);
  assert.deepEqual(settled.events(view, { goalId, afterSeq: 2 }, 2200).events, events);
});

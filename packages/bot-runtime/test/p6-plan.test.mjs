import test from 'node:test';
import assert from 'node:assert/strict';
import { BotLedger } from '../lib/ledger.js';

const owner = { nodeId: `bn_${'1'.repeat(32)}`, botId: 'bot_p6', accountId: 'account_p6', spaceId: 'space_p6', threadId: 'main:bot_p6:account_p6' };
const auth = { hostId: `h_${'2'.repeat(32)}`, grantEpoch: 1, switchRevision: 1, sessionId: 'session_p6' };
const fact = { revision: 0, kind: 'progress', at: 100, delivery: 'accepted', summary: '已受理' };
const source = (id, hostId = auth.hostId) => ({ ...owner, route: 'ordinary', requestId: `request_${id}`, sourceMessageId: `user:plan_${id}`, auth: { ...auth, hostId }, sourceRef: `source_${id}` });
function open(t, file = ':memory:') {
  const ledger = new BotLedger(file);
  ledger.threads.ensureMainThread(owner.botId, owner.accountId, 1);
  t.after(() => ledger.close());
  return ledger;
}

test('P6a.1 rejects cycles and keeps one goal with independent items', t => {
  const ledger = open(t);
  const entries = [
    { source: source('a'), fact },
    { source: source('b'), fact, dependsOn: [0], resourceKey: 'tree:workspace-a' },
  ];
  const created = ledger.coord.createPlan(entries, { title: '双机检查', maxPerBot: 10 });
  assert.equal(created.itemIds.length, 2);
  assert.equal(ledger.coord.row(created.itemIds[0]).goalId, created.goalId);
  assert.equal(ledger.coord.row(created.itemIds[1]).goalId, created.goalId);
  const view = { ...owner, visible: () => true };
  const plan = ledger.coord.plan(view, created.goalId, 100);
  assert.equal(plan.summary.total, 2);
  assert.equal(plan.items[0].ready, true);
  assert.equal(plan.items[1].ready, false);
  assert.equal(plan.items[1].reason, 'dependency');
  assert.throws(() => ledger.coord.createPlan([
    { source: source('cycle-a'), fact, dependsOn: [1] },
    { source: source('cycle-b'), fact, dependsOn: [0] },
  ]), { code: 'protocol/args-invalid' });
  assert.throws(() => ledger.coord.createPlan([
    { source: source('cycle-root'), fact },
    { source: source('cycle-left'), fact, dependsOn: [2] },
    { source: source('cycle-right'), fact, dependsOn: [1] },
  ]), { code: 'protocol/args-invalid' });
});

test('P6b hold freezes and resumes only pending items with operation idempotency', t => {
  const ledger = open(t);
  const created = ledger.coord.createPlan([{ source: source('hold'), fact, label: '独立核验' }]);
  const view = { ...owner, visible: () => true };
  const current = ledger.coord.plan(view, created.goalId, 100);
  assert.equal(current.items[0].label, '独立核验');
  const held = ledger.coord.holdPlan(view, created.goalId, 'hold-op', Number(current.revision), true, 110);
  assert.deepEqual(held, { goalId: created.goalId, revision: Number(current.revision) + 1, held: true });
  assert.equal(ledger.coord.plan(view, created.goalId, 111).items[0].reason, 'frozen');
  assert.deepEqual(ledger.coord.holdPlan(view, created.goalId, 'hold-op', Number(current.revision), true, 112), held);
  const resumed = ledger.coord.holdPlan(view, created.goalId, 'resume-op', held.revision, false, 120);
  assert.equal(resumed.held, false);
  assert.equal(ledger.coord.plan(view, created.goalId, 121).items[0].ready, true);
});

test('P6a.2 resource claim serializes same tree while different targets remain independent', t => {
  const ledger = open(t);
  const created = ledger.coord.createPlan([
    { source: source('same-a'), fact, resourceKey: 'tree:shared' },
    { source: source('same-b'), fact, resourceKey: 'tree:shared' },
    { source: source('other'), fact, resourceKey: 'tree:other' },
  ]);
  const view = { ...owner, visible: () => true };
  const [a, b, c] = created.itemIds;
  const first = ledger.coord.claimPlanItem(view, created.goalId, a, ledger.coord.row(a).revision, 100);
  assert.equal(first.itemId, a);
  assert.throws(() => ledger.coord.claimPlanItem(view, created.goalId, b, ledger.coord.row(b).revision, 100), { code: 'dsh/target-changed' });
  assert.equal(ledger.coord.claimPlanItem(view, created.goalId, c, ledger.coord.row(c).revision, 100).itemId, c);
});

test('P6a.2 finite concurrency rejects a third active claim and releases it after completion', t => {
  const ledger = open(t);
  const created = ledger.coord.createPlan([
    { source: source('limit-a'), fact, resourceKey: 'host:a' },
    { source: source('limit-b'), fact, resourceKey: 'host:b' },
    { source: source('limit-c'), fact, resourceKey: 'host:c' },
  ]);
  const view = { ...owner, visible: () => true };
  const [a, b, c] = created.itemIds;
  ledger.coord.claimPlanItem(view, created.goalId, a, ledger.coord.row(a).revision, 100, 2);
  ledger.coord.claimPlanItem(view, created.goalId, b, ledger.coord.row(b).revision, 100, 2);
  assert.throws(() => ledger.coord.claimPlanItem(view, created.goalId, c, ledger.coord.row(c).revision, 100, 2), { code: 'transport/rate-limited' });
  assert.equal(ledger.coord.append(a, { revision: 1, kind: 'final', at: 110, delivery: 'accepted', execution: 'succeeded', runId: 'run-limit-a', evidenceRef: 'proof-limit-a', summary: '完成' }), true);
  assert.equal(ledger.coord.claimPlanItem(view, created.goalId, c, ledger.coord.row(c).revision, 120, 2).itemId, c);
});

test('P6b preserves verified partial results, freezes unsent item on cancel, and deduplicates cancellation', t => {
  const ledger = open(t);
  const created = ledger.coord.createPlan([
    { source: source('ok'), fact },
    { source: source('fail'), fact, dependsOn: [0] },
    { source: source('cancel'), fact: { ...fact, delivery: 'prepared' } },
  ]);
  const view = { ...owner, visible: () => true };
  const [ok, fail, cancel] = created.itemIds;
  assert.equal(ledger.coord.append(ok, { revision: 1, kind: 'final', at: 200, delivery: 'accepted', execution: 'succeeded', runId: 'run-ok', evidenceRef: 'proof-ok', summary: '成功' }), true);
  assert.equal(ledger.coord.append(fail, { revision: 1, kind: 'failure', at: 210, delivery: 'accepted', execution: 'failed', ended: true, runId: 'run-fail', summary: '失败' }), true);
  const before = ledger.coord.plan(view, created.goalId, 220);
  assert.equal(before.summary.successful, 1);
  assert.equal(before.summary.failed, 1);
  assert.equal(before.summary.total, 3);
  const cancelled = ledger.coord.cancelPlanItem(view, created.goalId, cancel, 'op-cancel', ledger.coord.row(cancel).revision, 230);
  assert.equal(cancelled.state, 'cancelled');
  const duplicate = ledger.coord.cancelPlanItem(view, created.goalId, cancel, 'op-cancel', cancelled.revision - 1, 231);
  assert.deepEqual(duplicate, cancelled);
  assert.equal(ledger.coord.plan(view, created.goalId, 240).items.find(item => item.itemId === cancel).reason, 'frozen');
});

test('P6b restart turns in-flight approval into unknown and leaves no reusable resource claim', t => {
  const ledger = open(t);
  const created = ledger.coord.createPlan([{ source: source('restart'), fact, resourceKey: 'tree:restart' }]);
  const view = { ...owner, visible: () => true };
  const itemId = created.itemIds[0];
  ledger.coord.claimPlanItem(view, created.goalId, itemId, ledger.coord.row(itemId).revision, 100);
  ledger.coord.sweep(200, true);
  const row = ledger.coord.row(itemId);
  assert.equal(row.delivery, 'accepted');
  assert.equal(row.execution, 'unknown');
  assert.equal(ledger.coord.plan(view, created.goalId, 210).items[0].freshness, 'current');
});

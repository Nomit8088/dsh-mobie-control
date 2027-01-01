import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { parseDshWorkObserveReply, textCreationProof } from '@dsh-mobile/protocol';
import { ordinaryChecks, ordinaryRequirement, ordinarySettlement } from '../lib/work-settlement.js';
import { evaluateWork } from '../lib/work-evidence.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const instruction = '创建文件「回访.md」，内容为「四月例会」，再读回核对全文';
const text = `帮我在「工作台」工作区执行任务：${instruction}`;

function fixture() {
  const scope = { accountId: 'account', botId: 'bot', threadId: 'thread', nodeId: 'node' };
  const auth = { hostId: 'host', workspaceId: 'workspace', sessionId: 'session', grantEpoch: 3, switchRevision: 2,
    accountEpoch: 1, botGrantEpoch: 1, nodeEpoch: 1 };
  const origin = { text, revision: 6, hasAttachments: false, isQuoteEnvelope: false, sourceKind: 'user' };
  const action = { ...scope, text, sourceMessageId: 'user:turn', turnId: 'turn',
    target: { workspaceId: auth.workspaceId, workspaceName: '工作台' },
    preview: { instruction, workspaceName: '工作台', hostId: auth.hostId, sessionId: auth.sessionId },
    request: { action: 'send_to_session', hostId: auth.hostId, sessionId: auth.sessionId, instruction } };
  const fact = { sourceId: '1'.repeat(64), requestId: 'bot_' + '2'.repeat(32), runId: '3'.repeat(64), revision: 13, at: 18, kind: 'turn_end' };
  const row = { ...scope, auth, requestId: fact.requestId, sourceMessageId: action.sourceMessageId, route: 'ordinary', spaceId: '',
    itemId: 'item', goalId: 'goal', pending: 'approval', delivery: 'prepared' };
  const saved = ordinaryRequirement(action, row, origin);
  assert.ok(saved);
  Object.assign(row, { pending: 'none', delivery: 'accepted', settlement: saved, runId: fact.runId, ended: true,
    execution: 'unknown', revision: 4, sourceRevision: 23, observation: { sourceId: fact.sourceId, kind: fact.kind, revision: fact.revision, verifiedAt: 19 } });
  const binding = { ...scope, authority: 'coord', spaceId: null, requirement: origin.revision, originalId: row.goalId,
    hostId: auth.hostId, sessionId: auth.sessionId, grantEpoch: auth.grantEpoch, requestId: row.requestId, attemptId: row.itemId, runId: row.runId };
  const record = { binding, ...ordinaryChecks(row, binding, text, false), assignedAt: 4, activity: [4, 7, 8, 18], sequence: 4,
    events: [{ binding, id: 'end', kind: 'run', state: 'ended', at: 18, observedAt: 19 }], observedAt: 19, canonical: true,
    searchText: text, pending: false, freshness: 'current', observation: 'checklist' };
  fact.settlement = textCreationProof(fact, digest(instruction), 6, 10, digest);
  return { record, row, fact, origin, action };
}

test('requirements come only from the exact approved user instruction, never a shortened or quoted task', () => {
  const { action, row, origin } = fixture();
  for (const patch of [{ sourceKind: 'assistant' }, { hasAttachments: true }, { isQuoteEnvelope: true }, { revision: 0 }]) {
    assert.equal(ordinaryRequirement(action, row, { ...origin, ...patch }), undefined);
  }
  for (const changed of [text + '，并发给我', text + '，运行测试', text.replace('工作台', '其他'), text.replace('四月', '五月'),
    text.replace('回访.md', '../回访.md'), text.replace('再读回核对全文', '只写入'), `示例：${text}`, `先别${text}`]) {
    assert.equal(ordinaryRequirement({ ...action, text: changed }, row, { ...origin, text: changed }), undefined, changed);
  }
  assert.equal(ordinaryRequirement({ ...action, preview: { ...action.preview, instruction: '已省略' } }, row, origin), undefined);
  assert.doesNotMatch(JSON.stringify(row.settlement), /回访|四月|工作台/);
});

test('a current bound pair settles this goal only when both receipts are revalidated', () => {
  const { record, row, fact } = fixture();
  const events = ordinarySettlement(record, row, fact, 20);
  assert.equal(evaluateWork(record, [], 20, false).item.goal, 'unverified');
  assert.equal(evaluateWork(record, events, 20, false).item.goal, 'complete');
  assert.equal(evaluateWork(record, events, 20, false).finishedAt, 18);
  for (const omitted of events) assert.equal(evaluateWork(record, events.filter(e => e !== omitted), 20, false).item.goal, 'unverified');
  assert.deepEqual(ordinaryChecks(row, record.binding, text, true), {});
  assert.deepEqual(ordinaryChecks(row, record.binding, undefined, false), {});
  for (const modify of [({ record: r }) => { r.searchText += '并签名'; }, ({ record: r }) => { r.binding.requirement++; },
    ({ record: r }) => { r.binding.attemptId = 'other'; }, ({ record: r }) => { r.goalId = 'plan'; },
    ({ record: r }) => { r.binding.dispatchId = 'other'; }, ({ record: r }) => { r.events.push({ kind: 'final' }); },
    ({ row: r }) => { r.recovered = true; }, ({ row: r }) => { r.auth.workspaceId = 'new'; }, ({ row: r }) => { r.pending = 'question'; },
    ({ row: r }) => { r.execution = 'succeeded'; }, ({ row: r }) => { r.revision++; }, ({ row: r }) => { delete r.settlement; },
    ({ fact: f }) => { f.runId = '4'.repeat(64); }, ({ fact: f }) => { f.revision--; }, ({ fact: f }) => { f.at--; },
    ({ fact: f }) => { f.settlement.writeSeq--; }, ({ fact: f }) => { f.settlement.proof = 'a'.repeat(64); },
    ({ fact: f }) => { f.settlement = { evidenceRef: f.settlement.proof }; }, ({ fact: f }) => { delete f.settlement; }]) {
    const changed = structuredClone({ record, row, fact });
    modify(changed);
    assert.deepEqual(ordinarySettlement(changed.record, changed.row, changed.fact, 20), [], String(modify));
  }
});

test('detailed proof is private to negotiated terminal observations and must have ordered event coordinates', () => {
  const { fact } = fixture();
  const parse = (change, detail = true) => parseDshWorkObserveReply({ records: [{ ...fact, ...change }], resetRequired: false }, detail);
  assert.ok(parse({}));
  assert.equal(parse({}, false), null);
  for (const kind of ['failed', 'cancelled', 'running', 'bound']) assert.equal(parse({ kind }), null);
  for (const change of [{ proof: 'ref' }, { name: 'private' }, { writeSeq: 0 }, { readSeq: 7 }, { writeSeq: 9.5 }]) {
    assert.equal(parse({ settlement: { ...fact.settlement, ...change } }), null);
  }
});

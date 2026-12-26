import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BotLedger } from '../lib/ledger.js';
import { rankOffers, actionRpc } from '../lib/reply-action-service.js';

const scope = { accountId: 'a', botId: 'b', nodeId: 'n', threadId: 'topic', botGrantEpoch: 1 };
const topic = { schemaVersion: 1, threadId: scope.threadId };
const issue = { instanceId: 'git', revision: 3, projectId: 42, iid: 7, excerpt: 'do not persist' };
const candidates = [{ kind: 'brief', revision: 'target-1' }, { kind: 'plan', revision: 'target-1', expiresAt: 200 }];
const stale = { code: 'private/stale' };
const result = { schemaVersion: 1, kind: 'read', requestId: 'click', operationId: `op_${randomBytes(16).toString('base64url')}`, turnId: 'next' };

function fixture(t, { space, tool = true, stopped = false, negotiated = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'reply-actions-'));
  const path = join(dir, 'test.sqlite');
  const ledger = new BotLedger(path);
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const db = ledger.replyActions;
  ledger.setGrantStatus('b', 'a', 'enabled', 1, 1);
  ledger.beginTurnIntent({ ...scope, turnId: 't', requestId: 'request', argsDigest: 'digest', now: 2 });
  const op = ledger.privateRecords.begin(scope, 't', 'request', 3, space);
  if (negotiated) db.track(scope, op);
  if (tool) ledger.privateRecords.step('t', 'tool', 'bot_gitlab_read', stopped ? 'stopped' : 'succeeded', 4);
  const index = content => ledger.threads.indexHistoryMessages('b', 'a', space?.contextId ?? 'topic',
    [{ messageId: 'assistant', role: 'assistant', content, createdAt: 5 }], 5, space);
  if (!stopped) {
    index('original');
    ledger.privateRecords.bindAssistant('t', 'assistant', 5);
    if (negotiated) db.bind(scope, 't', 'assistant', space);
    if (tool && negotiated) db.record('t', { ...issue, messageDigest: createHash('sha256').update('original').digest('hex') }, 'result');
  }
  ledger.settleTurn('t', stopped ? 'cancelled' : 'completed', {}, 6);
  const args = { ...topic, ...(space && { spaceId: space.spaceId, contextId: space.contextId }) };
  const m = db.latest(scope, args);
  const list = (connection = 'one', displayGeneration = 1, offers = candidates) =>
    db.list(scope, { ...args, displayGeneration }, connection, m, offers, 10);
  const invoke = (page, index = 0) => ({ ...args, requestId: 'click', actionId: page.items[index].actionId,
    sourceMessageId: page.items[index].source.sourceMessageId, setRevision: page.setRevision });
  return { db, ledger, path, m, list, invoke, index, args };
}

test('reply actions claim the whole source across peers, atomically roll back preparation and replay only the original reference', t => {
  const { db, ledger, path, m, list, invoke } = fixture(t);
  assert.equal(m.source.sourceRevision, 2);
  assert.equal(m.issue.excerpt, undefined);
  const first = invoke(list());
  const other = invoke(list('two'), 1);
  const begin = () => ledger.beginTurnIntent({ ...scope, turnId: 'next', requestId: 'click', argsDigest: 'new', now: 11 });
  assert.throws(() => db.consume(scope, first, 'one', m, candidates, 11, () => { begin(); throw Error('rollback'); }), /rollback/);
  assert.equal(ledger.getTurnById('next'), null);
  assert.equal(db.peek(scope, other, 'two', 11), 'plan');
  assert.deepEqual(db.consume(scope, first, 'one', m, candidates, 11, kind => {
    assert.equal(kind, 'brief'); assert.equal(begin().kind, 'created'); return result;
  }), result);
  assert.throws(() => db.consume(scope, { ...other, requestId: 'race' }, 'two', m, candidates, 12, assert.fail), stale);
  assert.throws(() => db.replay(scope, other), { code: 'private/conflict' });
  assert.deepEqual(db.consume(scope, first, 'two', undefined, [], 999999, assert.fail), result);
  ledger.close();
  const restart = new BotLedger(path);
  t.after(() => restart.close());
  restart.reconcileCrashedTurns(13);
  assert.deepEqual(restart.replyActions.lookup(scope, first), result);
  assert.equal(restart.replyActions.lookup({ ...scope, receiptOwner: 'different-login' }, first), undefined);
  assert.deepEqual(restart.replyActions.resultSource(scope, first.requestId), m.source);
  assert.equal(restart.replyActions.lookup({ ...scope, botGrantEpoch: 2 }, first), undefined);
  assert.equal(restart.replyActions.lookup(scope, { ...first, contextId: 'elsewhere' }), undefined);
  restart.setGrantStatus('b', 'a', 'revoked', 2, 14);
  assert.equal(restart.replyActions.lookup(scope, first), undefined);
});

for (const refused of [true, false]) test(`read reservation before admission survives restart without false success · refused=${refused}`, async t => {
  const { ledger, path, args, invoke } = fixture(t);
  const gate = Promise.withResolvers();
  let starts = 0;
  const session = { authEpoch: { botGrant: 1 }, context: { gitlabConnection: true }, leaseExpiresAt: 500, loginAbsoluteExpiresAt: 600 };
  const ctx = { scope, signal: new AbortController().signal, actor: { negotiated: ['gitlab'], permissions: () => ({ connectors: true }) },
    connectionId: 'one', now: () => 10, assertAccess() {}, consumed() {}, startRead() { starts++; return gate.promise; } };
  const options = { ledger, engine: { readReplyText: () => 'original' },
    appConnections: { listGitlabForTools: () => ({ revision: 3, instances: [{ instanceId: 'git' }] }) },
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { expiresAt: 400 } }) } };
  const rpc = input => actionRpc(options, session, input, ctx);
  const click = invoke(await rpc({ ...args, displayGeneration: 1 }));
  const lookup = { ...args, namespace: 'action', requestId: click.requestId };
  const initial = rpc(click);
  assert.equal((await rpc(lookup)).state, 'pending');
  await assert.rejects(rpc(click), { code: 'private/result-unknown' });
  if (refused) {
    const { BotError } = await import('@dsh-mobile/protocol');
    gate.reject(new BotError('turn/quota-exceeded'));
    await assert.rejects(initial, { code: 'turn/quota-exceeded' });
  } else {
    gate.reject(new Error('lost transport'));
    await assert.rejects(initial, /lost transport/);
  }
  ledger.close();
  options.ledger = new BotLedger(path);
  t.after(() => options.ledger.close());
  options.ledger.reconcileCrashedTurns(13);
  if (refused) await assert.rejects(rpc(lookup), { code: 'turn/quota-exceeded' });
  else assert.equal((await rpc(lookup)).state, 'pending');
  await assert.rejects(rpc(click), { code: refused ? 'turn/quota-exceeded' : 'private/result-unknown' });
  await assert.rejects(rpc({ ...click, actionId: 'changed' }), { code: 'private/conflict' });
  assert.equal(starts, 1);
});

test('save invalidation compares shared snapshots, preserves other topics, subjects, revisions and non-save offers', t => {
  const { db, ledger, list, m, invoke } = fixture(t);
  const first = list('one', 1, [{ kind: 'save', revision: 'old:session1' }, ...candidates]);
  const second = list('two', 1, [{ kind: 'save', revision: 'old:session2' }]);
  const fresh = list('three', 1, [{ kind: 'save', revision: 'new:session3' }]);
  const others = [{ ...scope, threadId: 'other' }, { ...scope, accountId: 'other' }].map((s, i) => {
    const turnId = `turn${i}`, messageId = `msg${i}`, connection = `conn${i}`;
    ledger.setGrantStatus(s.botId, s.accountId, 'enabled', 1, 1);
    const requestId = `other_${i}`;
    assert.equal(ledger.beginTurnIntent({ ...s, turnId, requestId, argsDigest: 'digest', now: 12 }).kind, 'created');
    db.track(s, ledger.privateRecords.begin(s, turnId, requestId, 12));
    ledger.privateRecords.step(turnId, 'tool', 'bot_gitlab_read', 'succeeded', 13);
    ledger.threads.indexHistoryMessages(s.botId, s.accountId, s.threadId,
      [{ messageId, role: 'assistant', content: 'original', createdAt: 13 }], 13);
    ledger.privateRecords.bindAssistant(turnId, messageId, 13);
    db.bind(s, turnId, messageId);
    db.record(turnId, issue, 'plan');
    ledger.settleTurn(turnId, 'completed', {}, 14);
    const args = { ...topic, threadId: s.threadId, displayGeneration: 1 };
    const page = db.list(s, args, connection, db.latest(s, args), [{ kind: 'save', revision: 'old:other' }], 15);
    assert.equal(page.items.length, 1, JSON.stringify(s));
    return () => db.peek(s, { ...invoke(page), threadId: s.threadId }, connection, 16);
  });
  assert.deepEqual(db.reconcileSave(m, 'new'), new Map([['one', first.setRevision], ['two', second.setRevision]]));
  assert.throws(() => db.peek(scope, invoke(first), 'one', 16), stale);
  assert.throws(() => db.peek(scope, invoke(second), 'two', 16), stale);
  assert.equal(db.peek(scope, invoke(first, 1), 'one', 16), 'brief');
  assert.equal(db.peek(scope, invoke(fresh), 'three', 16), 'save');
  for (const peek of others) assert.equal(peek(), 'save');
});

test('ranking ignores dispatch and unregistered actions, deduplicates destinations and bounds the group', () => {
  const offers = ['dispatch','locateTask','plan','brief','refreshTask','forged','locateApproval','locateApproval']
    .map(kind => ({ kind, ref: 'target', revision: '1' }));
  assert.deepEqual(rankOffers(offers).map(x => x.kind), ['locateApproval','refreshTask','brief']);
  assert.deepEqual(rankOffers(offers.slice(0, 6)).map(x => x.kind), ['refreshTask','brief','plan']);
});

test('retire before async resolution, stale withdrawal and expiry sweep are scoped to the original display', t => {
  const { db, list, invoke } = fixture(t);
  const first = list();
  assert.ok(db.retire('one', 2));
  assert.throws(() => db.peek(scope, invoke(first), 'one', 11), stale);
  const fresh = list('one', 3);
  assert.equal(list('one', 2).items.length, 0);
  assert.equal(db.currentDisplay('one', 2), false);
  db.withdraw('one', first.setRevision);
  db.sweep(201);
  assert.throws(() => db.peek(scope, invoke(fresh, 1), 'one', 11), stale);
  assert.equal(db.peek(scope, invoke(fresh), 'one', 11), 'brief');
  db.withdraw('one', fresh.setRevision);
  assert.throws(() => db.peek(scope, invoke(fresh), 'one', 11), stale);
});

test('task navigation requires live evidence from this turn and rechecks the current revision', async t => {
  const { db, ledger, invoke, args } = fixture(t, { tool: false });
  const session = { authEpoch: { botGrant: 1 }, context: { coordTopics: true, coordView: true }, leaseExpiresAt: 500, loginAbsoluteExpiresAt: 600 };
  const ctx = { scope: { ...scope, permissions: { dshDispatch: true } }, signal: new AbortController().signal,
    connectionId: 'one', now: () => 10, coord: { view: () => ({}) }, assertAccess() {}, consumed() {}, startRead: assert.fail };
  const topic = { originThreadId: scope.threadId, goalId: 'goal', revision: 1 };
  const item = { execution: 'running', delivery: 'accepted', freshness: 'current', sourceMessageId: 'user:other' };
  const coord = { erasing: () => false, list: () => ({ goals: [topic] }), topics: { get: () => topic },
    items: () => [item], get: () => ({ items: [item], lastSeq: 2 }) };
  const options = { ledger: { replyActions: db, coord, getActiveTurn: () => ledger.getActiveTurn('b','a') },
    engine: { readReplyText: () => 'original' }, admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { expiresAt: 400 } }) } };
  const rpc = input => actionRpc(options, session, input, ctx);
  const list = displayGeneration => rpc({ ...args, displayGeneration });
  assert.deepEqual((await list(1)).items, []);
  item.sourceMessageId = 'user:t';
  const page = await list(2);
  assert.equal(page.items[0].kind, 'locateTask');
  topic.revision++;
  await assert.rejects(rpc(invoke(page)), stale);
  session.context.coordView = false;
  assert.deepEqual((await list(3)).items, []);
  session.context.coordView = true;
  item.freshness = 'stale';
  const check = await list(4);
  assert.equal(check.items[0].kind, 'refreshTask');
  assert.equal((await rpc(invoke(check))).ref, topic.goalId);
});

test('display retirement, source identity, target changes and lease expiry are checked at claim', t => {
  const { db, list, invoke, m, ledger } = fixture(t);
  const page = list();
  assert.deepEqual(page.items.map(i => i.expiresAt), [300010, 200]);
  const a = invoke(page);
  const b = invoke(list('two'));
  assert.throws(() => db.peek(scope, a, 'two', 11), stale);
  for (const key of ['botId', 'accountId', 'threadId', 'nodeId', 'botGrantEpoch']) {
    assert.throws(() => db.peek({ ...scope, [key]: 'other' }, a, 'one', 11), stale);
  }
  for (const key of ['threadId', 'sourceMessageId', 'spaceId', 'contextId', 'setRevision']) {
    assert.throws(() => db.peek(scope, { ...a, [key]: 'other' }, 'one', 11), stale);
  }
  assert.throws(() => db.consume(scope, a, 'one', m, [{ kind: 'brief', revision: 'target-2' }], 11, assert.fail), stale);
  assert.throws(() => db.peek(scope, invoke(page, 1), 'one', 200), stale);
  const fresh = invoke(list('one', 3));
  assert.equal(list('one', 2).items.length, 0);
  assert.throws(() => db.peek(scope, a, 'one', 12), stale);
  assert.equal(db.peek(scope, fresh, 'one', 12), 'brief');
  db.disconnect('one');
  assert.throws(() => db.peek(scope, fresh, 'one', 12), stale);
  assert.equal(db.peek(scope, b, 'two', 12), 'brief');
  ledger.beginTurnIntent({ ...scope, turnId: 'new', requestId: 'followup', argsDigest: 'd', now: 13 });
  ledger.settleTurn('new', 'failed', {}, 14);
  assert.equal(db.latest(scope, topic), undefined);
  assert.throws(() => db.peek(scope, b, 'two', 15), stale);
});

test('assistant binding survives an identical history refresh, never a changed or deleted source', t => {
  const { db, list, invoke, index, m } = fixture(t, { tool: false });
  assert.equal(m.operation, undefined);
  const a = invoke(list());
  index('original');
  assert.equal(db.peek(scope, a, 'one', 12), 'brief');
  index('changed');
  index('original');
  assert.equal(db.latest(scope, topic), undefined);
  assert.throws(() => db.peek(scope, a, 'one', 12), stale);
  const deleted = fixture(t);
  const sql = new DatabaseSync(deleted.path);
  try { sql.exec("PRAGMA foreign_keys=ON; DELETE FROM thread_history_index WHERE message_id='assistant'"); } finally { sql.close(); }
  assert.equal(deleted.db.latest(scope, topic), undefined);
});

test('only an opted-in operation can supply a stopped-turn source and consumed groups cannot be reissued', t => {
  assert.equal(fixture(t, { stopped: true, negotiated: false }).m, undefined);
  const { db, m, list, invoke } = fixture(t, { stopped: true });
  assert.equal(m.source.sourceKind, 'operation');
  assert.equal(m.source.sourceMessageId, m.operation.operationId);
  const offers = [{ kind: 'locateApproval', revision: '1' }];
  const args = invoke(list('one', 1, offers));
  db.consume(scope, args, 'one', m, offers, 11, () => ({ schemaVersion: 1, operationId: result.operationId,
    requestId: 'click', kind: 'navigate', target: 'approval', ref: 'approval' }));
  assert.equal(list('two', 1, offers).items.length, 0);
});

test('temporary context binding cannot cross spaces and is erased with history', t => {
  const space = { mode: 'temporary', spaceId: 'space', contextId: 'temporary' };
  const { db, ledger, args, m } = fixture(t, { space });
  assert.equal(m.source.spaceId, space.spaceId);
  assert.equal(db.latest(scope, topic), undefined);
  assert.equal(db.latest(scope, { ...args, spaceId: 'other' }), undefined);
  ledger.threads.clearContextHistory('b', 'a', space.contextId);
  assert.equal(db.latest(scope, args), undefined);
});

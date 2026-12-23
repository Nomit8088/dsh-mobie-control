import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { test } from 'node:test';
import { BotError, parseBotPrivateResult } from '@dsh-mobile/protocol';
import { PrivateGitlab } from '../lib/private-gitlab.js';
import { BotLedger, MastraEngine, validateBotRuntimeConfig } from '../lib/index.js';
import { setup } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const permissions = { search: true, browser: false, schedules: true, connectors: true };
const actor = { nodeId: 'bn_0123456789abcdef0123456789abcdef', botId: IDS.botId, accountId: IDS.accountId,
  authEpoch: { account: 1, node: 1, botGrant: 1 }, permissions: () => permissions, negotiated: ['gitlab'] };
const body = '完整评论正文只在详情中出现';
const plan = [['bot_gitlab_write', { request: { action: 'comment_issue', projectId: 'test/repo', iid: 7, body } }]];
const operationId = () => `op_${randomBytes(16).toString('base64url')}`;
function decide(card, approved = true) {
  const { confirmId, turnId, toolCallId, argsDigest, revision: expectedRevision } = card;
  return { schemaVersion: 1, threadId: card.source.threadId, confirmId, turnId, toolCallId, argsDigest, expectedRevision,
    operationId: operationId(), decision: approved ? { approved, grantScope: 'once' } : { approved } };
}
async function fixture(t, { detached = true, privateRecords = true } = {}) {
  const state = { writes: 0, live: 0, revision: 1, verified: true, reads: [], now: Date.now() };
  const connections = {
    status: (_, name) => name === 'gitlab' ? { status: 'connected' } : undefined,
    listGitlabForTools: () => ({ revision: state.revision, instances: [{ instanceId: 'a'.repeat(32), alias: null, host: 'gitlab.example.com' }] }),
    async useGitlab() { state.live++; return { ok: !state.failed }; },
    gitlabComments: () => ({
      async snapshot() { return { path: 'test/repo', iid: 7, authorId: 123, visibility: 'private', version: state.version ?? 1 }; },
      async post(_, value, consume) {
        state.beforeConsume?.();
        consume();
        state.writes++;
        assert.equal(value, body);
        assert.throws(consume);
        if (state.lost) throw new Error('connection lost after send');
        if (state.failed) throw new BotError('connector/auth-failed');
        return 99;
      },
      async inspect(_, noteId) { assert.equal(noteId, 99); return state.verified; },
    }),
  };
  const adapter = new PrivateGitlab(connections, randomBytes(32));
  const options = { now: () => state.now, appConnections: connections, privateGitlab: detached ? adapter : undefined,
    defaultSearch: { backend: async ({ query, signal }) => { state.reads.push(query); if (state.reads.length === 1) throw new Error('offline');
      if (state.holdSearch) return state.holdSearch(signal);
      return [{ title: 'Result', url: 'https://example.com', snippet: 'result from retry' }]; } } };
  const api = await setup(t, { spaces: false, engineOptions: options,
    scopeOptions: { permissions, capabilityPacks: ['core', 'search'] },
    turnOptions: { privateRecords, privateApproval: privateRecords, appConnectorActor: actor, assertAccess() {} } });
  const { ledger } = api.f;
  const threadId = ledger.threads.createThread(IDS.botId, IDS.accountId, 'test').threadId;
  const scope = api.scope(threadId);
  const ctx = { actor, scope, signal: new AbortController().signal, assertAccess() {} };
  const records = ledger.privateRecords;
  const read = (extra = {}, visible = () => true) => {
    const page = records.records(scope, { schemaVersion: 1, threadId, filter: 'all', ...extra }, visible, 'peer1', state.now);
    assert.ok(parseBotPrivateResult('bot/private/records', page));
    return page;
  };
  const ask = (onApproval = () => assert.fail('must not create a live waiter')) => api.turn(threadId, '给 GitLab 议题 7 添加评论', { plan: structuredClone(plan), onApproval });
  return { ...api, ledger, records, state, scope, ctx, threadId, read, ask, options };
}

test('Mastra transfers one call, retires both workflows and the marker, allows three followups and decides a non-first card exactly once', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 3; i++) {
    const original = await f.ask();
    assert.equal(original.terminal.status, 'completed');
    assert.equal(original.confirmations.length, 0);
    assert.equal(f.ledger.getActiveTurn(IDS.botId, IDS.accountId), null);
  }
  const db = new DatabaseSync(join(f.f.dir, 'mastra.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM mastra_workflow_snapshot').get().n, 0);
    for (const { content } of db.prepare('SELECT content FROM mastra_messages').all()) assert.doesNotMatch(content, /pendingToolApprovals|bot_gitlab_write/);
  } finally { db.close(); }
  for (let i = 0; i < 3; i++) assert.equal((await f.turn(f.threadId, `继续追问第 ${i + 1} 次`)).terminal.status, 'completed');
  const page = f.read({ filter: 'pending' });
  assert.equal(page.cards.length, 3);
  assert.equal(f.records.pendingDetached().length, 3);
  assert.equal(f.ledger.listPendingConfirmations(IDS.botId, IDS.accountId).length, 0);
  assert.equal(f.records.outbox().filter(x => x.kind === 'request').length, 3);
  assert.doesNotMatch(JSON.stringify([page, f.records.outbox()]), new RegExp(body));
  const card = page.cards[1];
  assert.equal(card.mode, 'detached');
  assert.equal(card.execution, 'not_started');
  const details = await f.engine.privateDetails(f.ctx, { schemaVersion: 1, threadId: f.threadId, confirmId: card.confirmId });
  assert.equal(details.details.at(-1).value, body);
  const args = decide(card);
  await assert.rejects(f.engine.respondConfirmation({ ...args, scope: f.scope }), { code: 'confirm/not-found' });
  await assert.rejects(f.engine.decidePrivate(f.ctx, { ...args, threadId: 'other' }), { code: 'confirm/mismatch' });
  await assert.rejects(f.engine.decidePrivate(f.ctx, { ...args, decision: { approved: true, grantScope: 'turn' } }), { code: 'confirm/mismatch' });
  const [a, b, c] = await Promise.all([f.engine.decidePrivate(f.ctx, args), f.engine.decidePrivate(f.ctx, decide(card, false)), f.engine.decidePrivate(f.ctx, args)]);
  assert.equal(a.card.execution, 'succeeded');
  assert.equal(b.card.decision, 'approved');
  assert.equal(c.card.decision, 'approved');
  assert.equal(f.state.writes, 1);
  assert.equal(f.state.live, 0);
  const lookup = { schemaVersion: 1, namespace: 'decide', operationId: args.operationId, threadId: f.threadId };
  assert.equal(f.records.lookup(f.scope, lookup, () => true).ref.confirmId, card.confirmId);
  assert.equal(f.records.lookup(f.scope, lookup, () => false).state, 'unknown');
  await assert.rejects(f.engine.decidePrivate(f.ctx, { ...args, decision: { approved: false } }), { code: 'private/conflict' });
  const refusal = await f.engine.decidePrivate(f.ctx, decide(page.cards[0], false));
  assert.equal(refusal.card.execution, 'not_executed');
  assert.equal((await f.engine.decidePrivate(f.ctx, decide(page.cards[0]))).card.decision, 'declined');
  assert.equal(f.state.writes, 1);
  assert.equal(f.read({ filter: 'pending' }).cards.length, 1);
  f.state.now = page.cards[2].expiresAt;
  assert.equal(f.read({ filter: 'pending' }).cards.length, 0);
  assert.equal(f.records.outbox().filter(x => x.kind === 'closed').length, 3);
  assert.equal(f.records.card(f.scope, page.cards[2].confirmId).decision, 'expired');
  assert.equal(f.records.card({ ...f.scope, botGrantEpoch: 2 }, card.confirmId), undefined);
  await f.engine.clearThread(f.scope, f.threadId);
  assert.equal(f.read().operations.length, 0);
  assert.equal(f.records.card(f.scope, card.confirmId), undefined);
});

test('live approval stays serial, validates the original topic, and records actual outcomes separately from approval', async t => {
  const f = await fixture(t, { detached: false });
  f.state.failed = true;
  await f.ask(async event => {
    const [card] = f.read().cards;
    assert.equal(card.confirmId, event.confirmation.confirmId);
    assert.equal(card.mode, 'live');
    await assert.rejects(f.engine.cancelTurn({ ...f.scope, threadId: 'different' }, card.turnId), { code: 'permission/denied' });
    await assert.rejects(f.engine.cancelTurn({ ...f.scope, botGrantEpoch: 2 }, card.turnId), { code: 'permission/denied' });
    await assert.rejects(f.turn(f.threadId, '还要继续'), { code: 'turn/busy' });
    const reply = await f.engine.decidePrivate(f.ctx, decide(card));
    assert.equal(reply.card.execution, 'waiting');
    assert.equal(f.state.live, 0);
    return true;
  });
  assert.equal(f.state.live, 1);
  assert.equal(f.read().cards[0].execution, 'failed');
  assert.equal(f.read().cards[0].grantScope, 'once');
  const [{ turnId, toolCallId }] = f.read().cards;
  assert.throws(() => f.records.liveExecution(turnId, toolCallId, 'running', f.state.now), { code: 'confirm/already-consumed' });
  await assert.rejects(f.engine.cancelTurn(f.scope, turnId), { code: 'turn/not-found' });
  await f.ask(async event => {
    const card = f.records.card(f.scope, event.confirmation.confirmId);
    await f.engine.decidePrivate(f.ctx, decide(card, false));
    return true;
  });
  assert.equal(f.state.live, 1);
  assert.equal(f.read().cards.find(c => c.decision === 'declined').execution, 'not_executed');
});

test('incomplete previews cannot be approved by either API and can still be declined', async t => {
  const f = await fixture(t, { detached: false });
  const large = structuredClone(plan);
  large[0][1].request.body = '长'.repeat(700);
  await f.turn(f.threadId, '给 GitLab 议题 7 添加评论', { plan: large, onApproval: async () => {
    const [card] = f.read().cards;
    assert.equal((await f.engine.privateDetails(f.ctx, decide(card))).complete, false);
    await assert.rejects(f.engine.decidePrivate(f.ctx, decide(card)), { code: 'private/stale' });
    await assert.rejects(f.engine.respondConfirmation({ scope: f.scope, ...decide(card) }), { code: 'private/stale' });
    assert.equal((await f.engine.decidePrivate(f.ctx, decide(card, false))).card.decision, 'declined');
    return true;
  } });
  assert.equal(f.state.live + f.state.writes, 0);
});

test('a mixed tool segment stays on the live path and never publishes a detached approval', async t => {
  const f = await fixture(t);
  await f.turn(f.threadId, '给 GitLab 议题 7 添加评论', {
    plan: [['bot_web_search', { query: 'cetus' }], ...structuredClone(plan)],
    onApproval: async event => {
      const card = f.records.card(f.scope, event.confirmation.confirmId);
      assert.equal(card.mode, 'live');
      await f.engine.decidePrivate(f.ctx, decide(card, false));
      return true;
    },
  });
  assert.equal(f.read().cards[0].decision, 'declined');
  assert.equal(f.records.outbox().some(row => row.kind === 'request'), false);
  assert.equal(f.state.live + f.state.writes, 0);
});

test('detached revalidation, failed, unknown, and read-back recovery never replay the original write', async t => {
  const f = await fixture(t);
  async function next(change) {
    await f.ask();
    const card = f.read({ filter: 'pending' }).cards[0];
    change();
    const args = decide(card);
    const result = await f.engine.decidePrivate(f.ctx, args);
    assert.deepEqual(await f.engine.decidePrivate(f.ctx, args), result);
    return result.card;
  }
  assert.equal((await next(() => { f.state.version = 2; })).execution, 'not_executed');
  assert.equal(f.state.writes, 0);
  assert.equal((await next(() => { f.state.failed = true; })).execution, 'failed');
  assert.equal((await next(() => { f.state.lost = true; })).execution, 'unknown');
  const card = await next(() => { f.state.failed = false; f.state.lost = false; f.state.verified = false; });
  assert.equal(card.execution, 'unknown');
  f.state.verified = true;
  assert.equal((await f.engine.privateDetails(f.ctx, { threadId: f.threadId, confirmId: card.confirmId })).card.execution, 'succeeded');
  assert.equal(f.state.writes, 3);
  f.ledger.setGrantStatus(IDS.botId, IDS.accountId, 'revoked', 2);
  assert.equal(f.read().cards.length, 0);
});

test('retry executes only the bound public read via the normal quota, without another model invocation', async t => {
  const f = await fixture(t);
  await f.turn(f.threadId, '联网搜索', { plan: [['bot_web_search', { query: 'cetus' }]] });
  const operation = f.read().operations[0];
  const step = operation.steps[0];
  assert.equal(step.retryable, true);
  const requestId = 'retry-search-1';
  const retryRead = { schemaVersion: 1, requestId, operationId: operation.operationId, threadId: f.threadId, toolCallId: step.toolCallId, expectedRevision: step.revision };
  const retry = async (overrides = {}) => {
    const result = [];
    for await (const ev of f.engine.sendTurnStream({ ...f.ctx, privateRecords: true, requestId, text: '重新查询', threadId: f.threadId,
      turnId: 'turn_search_1', retryRead, ...overrides })) result.push(ev);
    return result.at(-1);
  };
  const calls = f.model.calls.length;
  await assert.rejects(retry({ retryRead: { ...retryRead, expectedRevision: step.revision + 1 } }), { code: 'private/stale' });
  const reply = await retry();
  assert.equal(reply.status, 'completed');
  assert.match(reply.text, /result from retry/);
  assert.equal(reply.sources[0].url, 'https://example.com/');
  assert.equal((await retry()).status, 'completed');
  await assert.rejects(retry({ retryRead: undefined }), { code: 'turn/request-id-conflict' });
  assert.equal(f.model.calls.length, calls);
  assert.deepEqual(f.state.reads, ['cetus', 'cetus']);
  assert.equal(f.ledger.getAccountDailyUsage(IDS.accountId, f.state.now).searchCalls, 2);
  assert.ok(f.read().operations.every(op => !op.steps[0].retryable));
});

test('only the active read can be stopped, with no model replay and no late success', async t => {
  const f = await fixture(t);
  const original = await f.turn(f.threadId, '联网搜索', { plan: [['bot_web_search', { query: 'cetus' }]] });
  const operation = f.read().operations[0];
  const step = operation.steps[0];
  const requestId = 'retry-search-2';
  const retryRead = { schemaVersion: 1, requestId, operationId: operation.operationId, threadId: f.threadId, toolCallId: step.toolCallId, expectedRevision: step.revision };
  const calls = f.model.calls.length;
  const turnId = 'retry2';
  const search = Promise.withResolvers();
  f.state.holdSearch = signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    search.resolve(signal);
  });
  const result = Array.fromAsync(f.engine.sendTurnStream({ ...f.ctx, privateRecords: true, requestId, text: '重新查询', threadId: f.threadId,
    turnId, retryRead }));
  const signal = await search.promise;
  await assert.rejects(f.engine.cancelTurn(f.scope, original.terminal.turnId), { code: 'turn/not-found' });
  assert.equal(signal.aborted, false);
  await f.engine.cancelTurn(f.scope, turnId);
  assert.equal(signal.aborted, true);
  assert.equal((await result).at(-1).status, 'cancelled');
  assert.equal(f.read().operations.find(item => item.source.turnId === turnId).steps[0].state, 'stopped');
  assert.equal(f.model.calls.length, calls);
  f.state.now += 300_001;
  assert.ok(f.read().operations.every(op => !op.steps[0].retryable));
});

// Copy each committed SQLite snapshot while the next cross-store write is paused. Each recovery opens fresh DB handles.
function checkpoint(f, name) {
  const dir = join(f.f.dir, name);
  mkdirSync(dir);
  f.ledger.backupTo(join(dir, 'ledger.sqlite'));
  const db = new DatabaseSync(join(f.f.dir, 'mastra.sqlite'));
  try { db.prepare('VACUUM INTO ?').run(join(dir, 'mastra.sqlite')); }
  finally { db.close(); }
  return dir;
}
async function reopen(f, dataDir, inspect) {
  const config = validateBotRuntimeConfig({ dataDir, nodeId: actor.nodeId, platformId: IDS.platformId,
    platformOrigin: 'https://platform.example.com', models: [{ id: f.scope.defaultModel }], systemPrompt: 'test' });
  const ledger = new BotLedger(join(dataDir, 'ledger.sqlite'));
  const engine = new MastraEngine({ ...f.options, config, ledger, modelResolver: () => f.model });
  try {
    await engine.start();
    await inspect(ledger, engine);
  } finally { await engine.stop(); ledger.close(); }
}

test('cross-store recovery before/after each external mutation and SQLite checkpoint preserves one execution right', async t => {
  const f = await fixture(t);
  const dirs = [];
  const save = f.records.checkpoint.bind(f.records);
  f.records.checkpoint = (confirmId, phase) => {
    const [{ record }] = f.records.retiring();
    assert.equal(f.records.card(f.scope, confirmId), undefined);
    assert.equal(f.ledger.getConfirmation(confirmId), null);
    assert.equal(f.records.outbox().some(item => item.kind === 'request'), false);
    assert.throws(() => f.records.decide(f.scope, decide(record.card), f.state.now, () => assert.fail()), { code: 'confirm/not-found' });
    dirs.push(checkpoint(f, `before-${phase}`));
    save(confirmId, phase);
    dirs.push(checkpoint(f, `after-${phase}`));
  };
  const original = await f.ask();
  assert.equal(original.terminal.status, 'completed');
  assert.equal(dirs.length, 12);
  dirs.push(checkpoint(f, 'activated'));
  const [card] = f.read().cards;
  for (const dir of dirs) {
    await reopen(f, dir, async (ledger, engine) => {
      const records = ledger.privateRecords;
      assert.equal(records.retiring().length, 0);
      assert.equal(ledger.getTurnById(card.turnId).status, 'completed');
      assert.equal(records.pendingDetached().length, 1);
      assert.equal(records.outbox().filter(row => row.kind === 'request').length, 1);
      await assert.rejects(engine.respondConfirmation({ ...decide(card), scope: f.scope }), { code: 'confirm/not-found' });
      const result = await engine.decidePrivate(f.ctx, decide(card, false));
      assert.equal(result.card.decision, 'declined');
      assert.equal(records.pendingDetached().length, 0);
      assert.equal(records.outbox().filter(row => row.kind === 'closed').length, 1);
    });
  }
  assert.equal(f.state.writes + f.state.live, 0);
  const corrupt = checkpoint(f, 'bad-binding');
  const db = new DatabaseSync(join(corrupt, 'ledger.sqlite'));
  try {
    const before = new DatabaseSync(join(dirs[0], 'ledger.sqlite'), { readOnly: true });
    try {
      const row = before.prepare('SELECT transfer FROM private_cards').get();
      db.prepare(`UPDATE private_cards SET phase=0,transfer=json_set(?, '$.retirement.resourceId', 'wrong')`).run(row.transfer);
      db.exec("UPDATE turn_intents SET status='dispatched'; DELETE FROM private_notices");
    } finally { before.close(); }
  } finally { db.close(); }
  await reopen(f, corrupt, async ledger => {
    assert.equal(ledger.getTurnById(card.turnId).status, 'unknown');
    assert.equal(ledger.privateRecords.pendingDetached().length, 0);
    assert.equal(ledger.privateRecords.card(f.scope, card.confirmId), undefined);
  });
});

test('process recovery before and after the write fence and receipt does not re-dispatch', async t => {
  const f = await fixture(t);
  await f.ask();
  const [card] = f.read().cards;
  const args = decide(card);
  const snapshots = [];
  const commit = f.records.execution.bind(f.records);
  f.records.execution = (id, next, ...rest) => {
    if (next === 'running') snapshots.push([checkpoint(f, 'approved'), 'not_executed']);
    const result = commit(id, next, ...rest);
    if (next === 'running') snapshots.push([checkpoint(f, 'sending'), 'unknown']);
    return result;
  };
  const receipt = f.records.receipt.bind(f.records);
  f.records.receipt = (...input) => {
    receipt(...input);
    snapshots.push([checkpoint(f, 'receipt'), 'unknown']);
  };
  assert.equal((await f.engine.decidePrivate(f.ctx, args)).card.execution, 'succeeded');
  assert.equal(snapshots.length, 3);
  snapshots.push([checkpoint(f, 'settled'), 'succeeded']);
  for (const [dir, expected] of snapshots) {
    await reopen(f, dir, async (ledger, engine) => {
      assert.equal(ledger.privateRecords.card(f.scope, card.confirmId).execution, expected);
      assert.equal((await engine.decidePrivate(f.ctx, args)).card.execution, expected);
      const inspected = await engine.privateDetails(f.ctx, args);
      assert.equal(inspected.card.execution, dir.endsWith('receipt') ? 'succeeded' : expected);
      assert.equal(f.state.writes, 1);
    });
  }
});

test('revocation and expiry during revalidation burn the permit, old capabilities preserve serial approvals', async t => {
  const f = await fixture(t);
  await f.ask();
  const [card] = f.read().cards;
  f.state.beforeConsume = () => { f.state.now = card.expiresAt; };
  const result = await f.engine.decidePrivate(f.ctx, decide(card));
  assert.equal(result.card.execution, 'not_executed');
  assert.equal(f.state.writes, 0);
  await f.ask();
  const [pending] = f.read({ filter: 'pending' }).cards;
  f.state.beforeConsume = () => f.ledger.setGrantStatus(IDS.botId, IDS.accountId, 'revoked', 2);
  await assert.rejects(f.engine.decidePrivate(f.ctx, decide(pending)));
  assert.equal(f.state.writes, 0);
  assert.equal(f.read().cards.length, 0);
  const old = await fixture(t, { privateRecords: false });
  const approved = await old.ask(() => false);
  assert.equal(approved.confirmations.length, 1);
  assert.equal(old.state.live, 1);
  assert.equal(old.state.writes, 0);
  assert.equal(old.read().cards.length, 0);
});

test('topic cursors, visibility and records-only clients scope each projection independently', async t => {
  const f = await fixture(t);
  await f.ask();
  await f.ask();
  const args = { schemaVersion: 1, threadId: f.threadId, filter: 'all', limit: 1 };
  const { cards: [first], nextCursor: cursor } = f.read(args);
  assert.ok(cursor);
  assert.equal(f.records.card({ ...f.scope, threadId: 'other' }, first.confirmId), undefined);
  assert.equal(f.records.card({ ...f.scope, nodeId: 'other' }, first.confirmId), undefined);
  assert.equal(f.read({}, () => false).cards.length, 0);
  const partial = f.records.records(f.scope, args, (_, id) => !id, 'peer1', f.state.now, false);
  assert.equal(partial.cards.length, 0);
  assert.equal(partial.operations.length, 1);
  assert.equal(JSON.stringify(partial).includes('confirmId'), false);
  const next = { ...args, cursor };
  assert.throws(() => f.records.records(f.scope, next, () => true, 'peer2', f.state.now), { code: 'private/stale' });
  assert.throws(() => f.read({ ...next, filter: 'pending' }), { code: 'private/stale' });
  const otherThread = f.ledger.threads.createThread(IDS.botId, IDS.accountId, 'test2').threadId;
  await f.turn(otherThread, '给 GitLab 议题 7 添加评论', { plan: structuredClone(plan) });
  assert.notEqual(f.read(next).cards[0].confirmId, first.confirmId);
  assert.throws(() => f.records.records(f.scope, { ...next, threadId: otherThread }, () => true, 'peer1', f.state.now), { code: 'permission/denied' });
  await f.engine.decidePrivate(f.ctx, decide(first, false));
  assert.throws(() => f.read(next), { code: 'private/stale' });
  const [revoke] = f.records.outbox();
  assert.equal(revoke.kind, 'closed');
  assert.equal(f.records.hasNotice(revoke.id), true);
  assert.ok(f.records.outbox([revoke.id]).every(row => row.id !== revoke.id));
  f.records.ack(revoke.id);
  assert.equal(f.records.hasNotice(revoke.id), false);
});

test('restarted live waiters expire, and an acknowledged decision cannot be replayed on the next process', async t => {
  const f = await fixture(t, { detached: false });
  let pending, approved, card;
  await f.ask(async () => {
    [card] = f.read().cards;
    pending = checkpoint(f, 'live-pending');
    const created = f.records.decide.bind(f.records);
    f.records.decide = (...args) => {
      const result = created(...args);
      approved = checkpoint(f, 'live-approved');
      return result;
    };
    await f.engine.decidePrivate(f.ctx, decide(card));
    return true;
  });
  for (const dir of [pending, approved]) {
    await reopen(f, dir, async (ledger, engine) => {
      const record = ledger.privateRecords.card(f.scope, card.confirmId);
      assert.equal(record.decision, dir === pending ? 'expired' : 'approved');
      assert.equal(record.execution, dir === pending ? 'not_executed' : 'unknown');
      assert.equal(ledger.listPendingConfirmations(IDS.botId, IDS.accountId).length, 0);
      assert.deepEqual((await engine.decidePrivate(f.ctx, decide(card, false))).card, record);
    });
  }
  assert.equal(f.state.live, 1);
});

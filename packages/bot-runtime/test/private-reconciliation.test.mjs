import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Memory } from '@mastra/memory';
import { BotLedger, MastraEngine, validateBotRuntimeConfig } from '../lib/index.js';
import { PrivateGitlab } from '../lib/private-gitlab.js';
import { digestApproval } from '../lib/pending-action.js';
import { setup } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const { botId, accountId } = IDS;
const body = '仅供批准前查看的评论正文';
const permissions = { search: false, browser: false, schedules: true, connectors: true };
const actor = { nodeId: 'bn_0123456789abcdef0123456789abcdef', botId, accountId,
  authEpoch: { account: 1, node: 1, botGrant: 1 }, permissions: () => permissions, negotiated: ['gitlab'] };

for (const [cleanup, stage] of [['clear', 'receipt'], ['delete', 'lost'], ['revoke', 'late'], ['clear', 'late'],
  ['delete', 'before'], ['crash', 'receipt'], ['partial', 'receipt'], ['delete', 'succeeded'],
  ['delete-error', 'receipt'], ['crash-intact', 'receipt'], ['crash-delete', 'receipt'], ['unknown', 'receipt'], ['partial-rows', 'receipt'],
  ['residual', 'receipt'], ['legacy', 'receipt'], ['temporary', 'receipt']]) {
  test(`private ${cleanup} at ${stage} preserves only unresolved dispatch evidence across restart`, async t => {
    const paused = Promise.withResolvers(), resume = Promise.withResolvers();
    let writes = 0, inspections = 0;
    const connections = {
      status: (_, name) => name === 'gitlab' ? { status: 'connected' } : undefined,
      listGitlabForTools: () => ({ revision: 1, instances: [{ instanceId: 'a'.repeat(32), alias: null, host: 'gitlab.example.com' }] }),
      gitlabComments: () => ({
        async snapshot() { return { path: 'test/repo', iid: 7, authorId: 123, visibility: 'private' }; },
        async post(_, value, consume) {
          if (stage === 'before') { paused.resolve(); await resume.promise; }
          consume();
          writes++;
          if (stage === 'late') { paused.resolve(); await resume.promise; }
          if (stage === 'lost') throw new Error('lost response');
          return 99;
        },
        async inspect() { inspections++; return stage === 'succeeded'; },
      }),
    };
    const { f, turn, scope, engine, model } = await setup(t, { spaces: false, scopeOptions: { permissions },
      engineOptions: { appConnections: connections, privateGitlab: new PrivateGitlab(connections, randomBytes(32)) },
      turnOptions: { privateRecords: true, privateApproval: true, appConnectorActor: actor, assertAccess() {} } });
    const { ledger } = f;
    const threadId = ledger.threads.createThread(botId, accountId, 'test').threadId;
    const ctx = { actor, scope: scope(threadId), signal: new AbortController().signal, assertAccess() {} };
    const ask = async () => {
      await turn(threadId, '给议题添加评论 eraseprobe', { plan: [['bot_gitlab_write', { request: { action: 'comment_issue', projectId: 'test/repo', iid: 7, body } }]],
        onApproval: () => assert.fail('unexpected live call') });
      const [{ confirmId, turnId, toolCallId, argsDigest }] = ledger.privateRecords.records(ctx.scope,
        { schemaVersion: 1, threadId, filter: 'pending' }, () => true, 'peer').cards;
      return { schemaVersion: 1, threadId, confirmId, turnId, toolCallId, argsDigest, expectedRevision: 1,
        operationId: `op_${randomBytes(16).toString('base64url')}`, decision: { approved: true, grantScope: 'once' } };
    };
    const args = await ask();
    const { confirmId, operationId } = args;
    const preview = ledger.privateRecords.material(ctx.scope, confirmId).sealed;
    const pending = engine.decidePrivate(ctx, args);
    const held = stage === 'late' || stage === 'before';
    if (held) await Promise.race([paused.promise, pending.then(() => assert.fail('did not pause'))]);
    else assert.equal((await pending).card.execution, stage === 'succeeded' ? 'succeeded' : 'unknown');
    const prior = ledger.privateRecords.material(ctx.scope, confirmId);
    if (held) assert.equal(prior.card.execution, stage === 'late' ? 'running' : 'waiting');
    if (stage === 'receipt') await engine.decidePrivate(ctx, { ...args, operationId: `op_${randomBytes(16).toString('base64url')}`, decision: { approved: false } });
    const path = join(f.dir, 'restart.sqlite');
    const temporary = cleanup === 'temporary' && ledger.spaces.temporaryContext(botId, accountId, threadId, 'test', IDS.personal);
    if (temporary) ledger.threads.indexHistoryMessages(botId, accountId, temporary,
      [{ messageId: 'tmp-secret', role: 'user', content: 'eraseprobe', createdAt: 10 }], Date.now(), { spaceId: IDS.personal, contextId: temporary });
    const crash = cleanup.startsWith('crash');
    const deleting = cleanup === 'delete-error' || cleanup === 'crash-delete';
    const search = (db, tid = threadId, user = accountId) => db.threads.searchHistory({ botId, accountId: user, threadId: tid, query: 'eraseprobe' });
    const history = search(ledger);
    assert.equal(history.length, 1);
    const siblings = [accountId, 'another'].map(user => {
      const id = ledger.threads.createThread(botId, user, 'other').threadId;
      ledger.threads.indexHistoryMessages(botId, user, id, [{ messageId: `other-${user}`, role: 'user', content: 'eraseprobe ' + 'other '.repeat(50), createdAt: 10 }]);
      return [id, user];
    });
    ledger.threads.upsertSummary({ botId, accountId, threadId, summaryText: 'eraseprobe', coveredMessageIds: [history[0].messageId], coveredUntilTs: Date.now() });
    const assertClean = db => {
      assert.deepEqual(search(db), []);
      assert.equal(db.threads.getSummary(botId, accountId, threadId), null);
      const topic = db.threads.getThread(botId, accountId, threadId);
      if (deleting || cleanup === 'delete') assert.equal(topic, null);
      else { assert.equal(topic.messageCount, 0); assert.equal(topic.lastMessageAt ?? null, null); }
      for (const [id, user] of siblings) assert.equal(search(db, id, user).length, 1);
      assert.equal(db.coord.erasing(botId, accountId, threadId), false);
    };
    const assertFenced = db => {
      assert.equal(db.coord.erasing(botId, accountId, threadId), true, 'ledger alone has no message-store evidence');
      assert.deepEqual(search(db), []);
      assert.equal(db.threads.getSummary(botId, accountId, threadId), null);
      assert.equal(db.threads.searchHistory({ botId, accountId, query: 'eraseprobe', limit: 1 })[0]?.threadId, siblings[0][0]);
      assert.equal(db.threads.getIndexedMessage(botId, accountId, history[0].messageId), null);
      if (temporary) {
        assert.deepEqual(db.threads.searchHistory({ botId, accountId, query: 'eraseprobe', space: { spaceId: IDS.personal } }), []);
        assert.equal(db.threads.getIndexedMessage(botId, accountId, 'tmp-secret'), null);
      }
      assert.equal(db.privateRecords.card(ctx.scope, confirmId), undefined);
      assert.equal(db.privateRecords.lookup(ctx.scope, { namespace: 'decide', operationId, threadId }, () => true).state, 'unknown');
      assert.deepEqual(db.privateRecords.records(ctx.scope, { schemaVersion: 1, threadId, filter: 'all' }, () => true, 'peer').operations, []);
    };
    if (cleanup === 'clear') await engine.clearThread(ctx.scope, threadId);
    else if (cleanup === 'legacy') {
      ledger.coord.beginErase(botId, accountId, threadId);
      ledger.reconcileCrashedTurns();
      assertFenced(ledger);
      await engine.clearThread(ctx.scope, threadId);
    }
    else if (cleanup === 'delete') await engine.deleteThread(ctx.scope, threadId);
    else if (cleanup !== 'revoke') {
      const original = Memory.prototype.deleteThread;
      const get = Memory.prototype.getThreadById;
      let uncertain = false;
      t.mock.method(Memory.prototype, 'getThreadById', async function (args) {
        if (uncertain) throw new Error('message store unavailable');
        return get.call(this, args);
      });
      let intact = true;
      const remove = t.mock.method(Memory.prototype, 'deleteThread', async function (id) {
        if (intact) {
          if (cleanup === 'crash-intact') ledger.backupTo(path);
          throw new Error('interrupted before deletion');
        }
        if (cleanup === 'residual') return this.deleteMessages([history[0].messageId]);
        if (cleanup === 'partial-rows') await this.deleteMessages([history[0].messageId]);
        else await original.call(this, id);
        if (crash) ledger.backupTo(path);
        uncertain = cleanup === 'unknown' || !!temporary;
        throw new Error('interrupted after deletion');
      });
      await assert.rejects(engine.clearThread(ctx.scope, threadId), /interrupted before deletion/);
      assert.equal(ledger.coord.erasing(botId, accountId, threadId), false);
      assert.deepEqual(ledger.privateRecords.material(ctx.scope, confirmId), prior);
      assert.deepEqual(search(ledger), history);
      intact = false;
      if (cleanup === 'residual') await assert.rejects(engine.clearThread(ctx.scope, threadId));
      else if (cleanup !== 'crash-intact') await assert.rejects(deleting ? engine.deleteThread(ctx.scope, threadId) : engine.clearThread(ctx.scope, threadId), /interrupted after deletion/);
      if (uncertain || cleanup === 'partial-rows' || cleanup === 'residual') {
        assertFenced(ledger);
        assert.ok(!JSON.stringify(await engine.listThreads(ctx.scope)).includes('eraseprobe'));
        await assert.rejects(engine.listHistory(ctx.scope));
        await assert.rejects(engine.privateDetails(ctx, { schemaVersion: 1, threadId, confirmId }));
        uncertain = false;
        remove.mock.restore();
        await engine.clearThread(ctx.scope, threadId);
      }
      if (!crash) assertClean(ledger);
    } else {
      ledger.setGrantStatus(botId, accountId, 'revoked', 2);
      await engine.suspendAllForUser(botId, accountId);
    }
    resume.resolve();
    if (held) await assert.rejects(pending, { code: 'confirm/not-found' });
    if (cleanup !== 'crash-intact') await assert.rejects(engine.privateDetails(ctx, { schemaVersion: 1, threadId, confirmId }));
    if (!crash) await assert.rejects(engine.decidePrivate(ctx, args));
    assert.equal(writes, stage === 'before' ? 0 : 1);
    assert.equal(inspections, stage === 'receipt' || stage === 'succeeded' ? 1 : 0);
    if (!crash) ledger.backupTo(path);
    else await engine.stop();
    const restarted = new BotLedger(path);
    try {
      restarted.reconcileCrashedTurns();
      if (crash) {
        assertFenced(restarted);
        const config = validateBotRuntimeConfig({ nodeId: actor.nodeId, platformId: IDS.platformId, dataDir: f.dir,
          platformOrigin: 'https://platform.example.com', systemPrompt: 'test', models: [{ id: 'mock/p7-engine' }],
          providers: { mock: { providerId: 'mock', api: 'chat' } } });
        const empty = new MastraEngine({ config, ledger: restarted, mastraDbPath: join(f.dir, 'missing.sqlite'), modelResolver: () => model });
        try {
          await empty.start();
          assertFenced(restarted);
          await assert.rejects(empty.clearThread(ctx.scope, threadId), { code: 'turn/busy' });
        } finally { await empty.stop(); }
        const reopened = new MastraEngine({ config, ledger: restarted, modelResolver: () => model });
        try {
          await reopened.start();
          if (cleanup === 'crash-intact') {
            assert.equal(restarted.coord.erasing(botId, accountId, threadId), false);
            assert.deepEqual(search(restarted), history);
            assert.deepEqual(restarted.privateRecords.material(ctx.scope, confirmId), prior);
            assert.ok((await reopened.listHistory(ctx.scope)).items.length);
            return;
          }
        } finally { await reopened.stop(); }
      }
      if (cleanup !== 'revoke') assertClean(restarted);
      const records = restarted.privateRecords;
      assert.equal(records.card(ctx.scope, confirmId), undefined);
      if (stage !== 'lost') assert.throws(() => records.receipt(confirmId, 'replaced'), { code: 'private/conflict' });
      assert.equal(records.lookup(ctx.scope, { namespace: 'decide', operationId, threadId }, () => true).state, 'unknown');
      assert.deepEqual(records.records(ctx.scope, { schemaVersion: 1, threadId, filter: 'all' }, () => true, 'peer').operations, []);
      assert.ok(records.outbox().every(n => n.kind === 'closed'));
    } finally { restarted.close(); }
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      if (cleanup !== 'revoke') {
        for (const table of ['thread_history_index', 'thread_history_fts']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE message_id=?`).get(history[0].messageId).n, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM thread_history_fts WHERE thread_history_fts MATCH 'eraseprobe'").get().n, 2);
      }
      for (const table of ['private_cards', 'private_operations', 'private_decisions']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 0);
      const rows = db.prepare("SELECT 1 FROM sqlite_master WHERE name='private_reconciliation'").get()
        ? db.prepare('SELECT * FROM private_reconciliation').all() : [];
      assert.equal(rows.length, stage === 'succeeded' ? 0 : writes, 'each unresolved external write needs one durable record after cleanup');
      if (rows.length) {
        const [row] = rows;
        assert.equal(row.confirm_id, confirmId);
        assert.equal(row.op, operationId);
        assert.equal(row.digest, digestApproval(args));
        assert.equal(row.args_digest, args.argsDigest);
        if (cleanup === 'revoke') assert.equal(row.receipt, null);
        else if (stage === 'late') assert.ok(row.receipt);
        else assert.equal(row.receipt, prior.receipt ?? null);
        for (const secret of [preview, body, prior.card.target, '给议题添加评论']) assert.ok(!JSON.stringify(row).includes(secret));
      }
    } finally { db.close(); }
    if (cleanup === 'clear') {
      const fresh = await ask();
      await assert.rejects(engine.decidePrivate(ctx, { ...fresh, operationId }), { code: 'private/conflict' });
      assert.equal(writes, 1);
    }
  });
}

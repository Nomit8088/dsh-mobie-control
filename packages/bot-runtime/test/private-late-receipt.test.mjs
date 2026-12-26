import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS } from '@dsh-mobile/protocol';
import { BotAppConnectionStore } from '../lib/app-connection-store.js';
import { BotAppConnections } from '../lib/app-connections.js';
import { BotLedger } from '../lib/index.js';
import { PrivateGitlab } from '../lib/private-gitlab.js';
import { PrivateService } from '../lib/private-service.js';
import { setup } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const nodeId = 'bn_0123456789abcdef0123456789abcdef', botId = 'bot_fixture';
const body = 'private-late-comment'.repeat(200), token = 'fixture-connector-only';
const permissions = { connectors: true, schedules: true, browser: false, search: false };
const project = { id: 23, path_with_namespace: 'group/repo', visibility: 'private', archived: false, issues_access_level: 'enabled' };
const issue = { project_id: 23, id: 42, iid: 7, confidential: false, updated_at: '2026-12-20T10:00:00Z' };
const note = { id: 52, noteable_id: 42, noteable_iid: 7, project_id: 23, noteable_type: 'Issue', author: { id: 9 }, body, system: false, internal: false };

// Only DNS and the socket are substituted. Decisions enter through PrivateService.rpc,
// including its session, grant, original-card and connector visibility checks.
for (const scenario of ['normal', 'clear', 'delete', 'mid-body', 'before-dial', 'revoked', 'session', 'permission',
  'revision', 'invalid-id', 'malformed', 'redirect', 'oversize', 'forbidden']) {
  test(`R2a real GitLab connector: ${scenario}`, async t => {
    const accountId = `acc_${randomBytes(16).toString('base64url')}`;
    const actor = { accountId, nodeId, botId, authEpoch: { botGrant: 1, account: 1, node: 1 },
      negotiated: ['gitlab'], permissions: () => permissions };
    const hold = Promise.withResolvers(), resume = Promise.withResolvers();
    const pause = () => { hold.resolve('paused'); return resume.promise; };
    let writes = 0, readsAfter = 0, beforePost = false, deciding = false, authorized = true;
    const db = new DatabaseSync(':memory:');
    const network = {
      async resolve() {
        if (scenario === 'before-dial' && beforePost) await pause();
        return [{ address: '93.184.215.14', family: 4 }];
      },
      dial(url, options, reply) {
        const req = new EventEmitter();
        req.end = async data => {
          const path = url.pathname;
          let statusCode = 200, value;
          if (options.method === 'POST') {
            writes++;
            assert.equal(path, '/forge/api/v4/projects/23/issues/7/notes');
            assert.deepEqual(JSON.parse(data), { body });
            if (scenario !== 'mid-body') await pause();
            statusCode = scenario === 'redirect' ? 307 : scenario === 'forbidden' ? 403 : 201;
            value = { id: scenario === 'invalid-id' ? '52' : 52 };
          } else {
            if (writes) readsAfter++;
            if (deciding && path.endsWith('/issues/7')) beforePost = true;
            value = path.endsWith('/user') ? { id: 9, username: 'tester', state: 'active' }
              : path.endsWith('/notes/52') ? note : path.endsWith('/issues/7') ? issue : project;
          }
          async function* chunks() {
            if (options.method === 'POST') {
              if (scenario === 'mid-body') { yield '{"id":'; await pause(); yield '52}'; return; }
              if (scenario === 'malformed') { yield '{"id":52'; return; }
              if (scenario === 'oversize') yield ' '.repeat(1024 * 1024);
            }
            yield JSON.stringify(value);
          }
          reply(Object.assign(Readable.from(chunks()), { statusCode, headers: {} }));
        };
        return req;
      },
    };
    const appConnections = new BotAppConnections({ nodeId, platformId: 'platform', platformOrigin: 'https://platform.example.com',
      gitlab: { enabled: true } }, new BotAppConnectionStore(db), undefined, 10, randomBytes(32), network);
    t.after(async () => { resume.resolve(); await appConnections.close(); db.close(); });
    await appConnections.gitlab(actor, { action: 'connect', baseUrl: 'https://gitlab.example.test/forge', accessToken: token });
    const privateGitlab = new PrivateGitlab(appConnections, randomBytes(32));
    const { f, engine, scope, turn } = await setup(t, { spaces: false, scopeOptions: { botId, accountId, permissions },
      engineOptions: { appConnections, privateGitlab },
      turnOptions: { privateRecords: true, privateApproval: true, appConnectorActor: actor, assertAccess() {} } });
    const { ledger } = f;
    const registration = { botId, operationId: 'op_gitlab', revision: 1 };
    ledger.beginPersonalOperation({ ...registration, schemaVersion: 1, platformId: IDS.platformId, nodeId,
      ownerAccountId: accountId, issuedAt: Date.now(), expiresAt: Date.now() + 60000,
      change: { type: 'upsert', displayName: 'GitLab', avatar: null } }, registration.operationId);
    ledger.finishPersonalOperation({ ...registration, status: 'applied', error: null, descriptor: { botId,
      displayName: 'GitLab', description: '', avatar: null, status: 'enabled', definitionRevision: 1, allowedModels: [], capabilityPacks: ['core'] } });
    ledger.setGrantStatus(botId, accountId, 'enabled', 1);
    engine.loadPersonalBot(ledger.listPersonalBotDefinitions().find(item => item.botId === botId));
    const { threadId } = ledger.threads.createThread(botId, accountId, 'test');
    const session = { ...actor, scope: scope(threadId), context: { privateRecords: true, privateApproval: true,
      gitlabConnection: true, negotiatedCaps: [BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL] } };
    const peer = { id: 'fixture', session, closed: false, closedSignal: new AbortController() };
    const admission = { nodeId, checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1 } }),
      checkAccountBotAccess: () => ({ allowed: authorized }), getAccountPolicy: () => ({ status: 'enabled', permissions }) };
    const svc = new PrivateService({ ledger, admission, engine, appConnections, privateGitlab },
      { peers: [], visible: () => true, send: assert.fail });
    t.after(() => svc.close());
    await turn(threadId, '添加评论', { plan: [['bot_gitlab_write', { request: {
      action: 'comment_issue', projectId: 'group/repo', iid: 7, body } }]], onApproval: assert.fail });
    const topic = { schemaVersion: 1, threadId };
    const [card] = (await svc.rpc(peer, session, 'bot/private/records', { ...topic, filter: 'pending' })).cards;
    const { confirmId, turnId, toolCallId, argsDigest } = card;
    const operationId = `op_${randomBytes(16).toString('base64url')}`;
    const args = { ...topic, confirmId, turnId, toolCallId, argsDigest, expectedRevision: 1,
      decision: { approved: true, grantScope: 'once' }, operationId };
    deciding = true;
    const result = svc.rpc(peer, session, 'bot/private/decide', args).then(r => r.card.execution, err => err.code ?? err.message);
    assert.equal(await Promise.race([hold.promise, result]), 'paused');
    try {
      if (scenario === 'delete') await engine.deleteThread(session.scope, threadId);
      else if (scenario === 'revoked') {
        ledger.setGrantStatus(botId, accountId, 'revoked', 2);
        await engine.suspendAllForUser(botId, accountId);
      } else if (scenario !== 'normal') await engine.clearThread(session.scope, threadId);
      if (scenario === 'session') peer.session = null;
      if (scenario === 'permission') authorized = false;
      if (scenario === 'revision') {
        const { revision, instances } = appConnections.listGitlabForTools(actor);
        await appConnections.gitlab(actor, { action: 'toggle', instanceId: instances[0].instanceId, revision, botEnabled: false });
      }
    } finally { resume.resolve(); }
    const outcome = await result;
    assert.equal(writes, scenario === 'before-dial' ? 0 : 1);
    assert.equal(readsAfter, scenario === 'normal' ? 4 : 0);
    if (scenario === 'normal') return assert.equal(outcome, 'succeeded');
    assert.equal(outcome, 'confirm/not-found');
    const path = join(f.dir, 'receipt.sqlite');
    ledger.backupTo(path);
    const restarted = new BotLedger(path);
    const copy = new DatabaseSync(path, { readOnly: true });
    try {
      restarted.reconcileCrashedTurns();
      const records = restarted.privateRecords;
      assert.equal(records.card(session.scope, confirmId), undefined);
      assert.equal(records.lookup(session.scope, { ...topic, namespace: 'decide', operationId }, () => true).state, 'unknown');
      assert.throws(() => records.decide(session.scope, args, Date.now(), assert.fail));
      const rows = copy.prepare('SELECT * FROM private_reconciliation').all();
      assert.equal(rows.length, writes);
      if (!writes) return;
      const [row] = rows;
      assert.equal(row.op, operationId);
      assert.equal(row.args_digest, argsDigest);
      assert.equal(row.confirm_id, confirmId);
      const trusted = ['clear', 'delete', 'mid-body'].includes(scenario);
      assert.equal(row.receipt !== null, trusted, 'durable receipt after restart');
      if (trusted || scenario === 'revoked') assert.throws(() => records.receipt(confirmId, 'replacement'), { code: 'private/conflict' });
      if (!trusted) return;
      assert.ok(row.receipt.length < body.length && privateGitlab.canSee(actor, row.receipt, { threadId, confirmId }));
      assert.equal(privateGitlab.canSee(actor, row.receipt, { threadId, confirmId: 'unrelated' }), false);
      for (const secret of [body, token, 'group/repo']) assert.ok(!JSON.stringify(row).includes(secret));
    } finally { copy.close(); restarted.close(); }
  });
}

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BotAppConnectionStore } from '../lib/app-connection-store.js';
import { BotAppConnections } from '../lib/app-connections.js';
import { replyIssueRequest, replyReadLabels } from '../lib/reply-action-read.js';
import { setup } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const permissions = { connectors: true, schedules: false, browser: false, search: false };
const actor = { nodeId: 'bn_0123456789abcdef0123456789abcdef', botId: 'bot_reply', accountId: `acc_${randomBytes(16).toString('base64url')}`,
  authEpoch: { account: 1, node: 1, botGrant: 1, registration: 1 }, permissions: () => permissions, negotiated: ['gitlab'] };
const read = ['bot_gitlab_read', { request: { action: 'get_issue', projectId: 23, iid: 7 } }];
const query = '请帮我查询 GitLab 23#7';
async function fixture(t, dynamic = true) {
  const project = { id: 23, path_with_namespace: 'team/project' };
  const issue = { project_id: 23, id: 91, iid: 7, title: '导出清单', description: '仅导出已选内容\n/close @all',
    state: 'opened', updated_at: '2026-10-01T00:00:00Z' };
  const calls = [];
  const server = createServer((req, res) => {
    assert.equal(req.method, 'GET');
    calls.push(req.url);
    if (req.url === '/forge/api/v4/user') return res.end(JSON.stringify({ id: 1, username: 'tester' }));
    if (req.url === '/forge/api/v4/projects/23') return res.end(JSON.stringify(project));
    if (['23', 'team/project', 'other/repo'].some(id => decodeURIComponent(req.url) === `/forge/api/v4/projects/${id}/issues/7`)) {
      return res.end(JSON.stringify(issue));
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const db = new DatabaseSync(':memory:');
  const connections = new BotAppConnections({ nodeId: actor.nodeId, platformId: IDS.platformId,
    platformOrigin: 'https://platform.example.com', gitlab: { enabled: true } }, new BotAppConnectionStore(db), undefined, 10, randomBytes(32), {
    resolve: async () => [{ address: '93.184.215.14', family: 4 }],
    dial: (url, opts, reply) => request({ hostname: '127.0.0.1', port: server.address().port,
      path: url.pathname + url.search, method: opts.method, headers: opts.headers, signal: opts.signal }, reply),
  });
  t.after(async () => { await connections.close(); db.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); });
  const { connection } = await connections.gitlab(actor, { action: 'connect', baseUrl: 'https://gitlab.example.test/forge', accessToken: 'unit-test-token-only' });
  const options = { privateRecords: true, replyActions: true, appConnectorActor: actor, assertAccess() {} };
  const { botId, accountId } = actor;
  const api = await setup(t, { spaces: false, p2: { dynamic }, scopeOptions: { botId, accountId, permissions }, turnOptions: options, engineOptions: { appConnections: connections } });
  const { ledger } = api.f;
  const registration = { botId, operationId: 'op_reply', revision: 1 };
  ledger.beginPersonalOperation({ ...registration, schemaVersion: 1, platformId: IDS.platformId, nodeId: actor.nodeId,
    ownerAccountId: accountId, issuedAt: Date.now(), expiresAt: Date.now() + 60_000,
    change: { type: 'upsert', displayName: 'GitLab', avatar: null } }, registration.operationId);
  ledger.finishPersonalOperation({ ...registration, status: 'applied', error: null,
    descriptor: { botId, displayName: 'GitLab', description: '', avatar: null, status: 'enabled',
      definitionRevision: 1, allowedModels: [], capabilityPacks: ['core'] } });
  ledger.setGrantStatus(botId, accountId, 'enabled', 1);
  api.engine.loadPersonalBot(ledger.listPersonalBotDefinitions().find(bot => bot.botId === botId));
  const thread = ledger.threads.createThread(botId, accountId, '测试').threadId;
  const scope = api.scope(thread);
  const latest = () => api.f.ledger.replyActions.latest(scope, { threadId: thread });
  const invoke = (kind, source = latest()) => {
    options.replyAction = { kind, originRef: source.originRef, issue: source.issue, operationId: `op_${randomBytes(16).toString('base64url')}` };
    return api.turn(thread, replyReadLabels[kind]);
  };
  return { ...api, scope, thread, latest, invoke, calls, issue, project, options, connections, connection };
}

test('Only an exact authored GitLab target can produce query material, including base path and instance identity', async t => {
  const f = await fixture(t);
  const parse = text => replyIssueRequest(text, f.connections, actor);
  const target = parse(query);
  assert.equal(target.instanceId, f.connection.instanceId);
  assert.deepEqual(parse('/gitlab 23#7'), target);
  assert.deepEqual(parse(`/gitlab ${target.instanceId} 23#7`), target);
  assert.equal(parse('查看 https://gitlab.example.test/forge/team/project/-/issues/7').projectId, 'team/project');
  for (const text of ['你好', `> ${query}`, `示例：${query}`, `${query} 再删除`, '不要查询 GitLab 23#7', '/gitlab 23#0',
    '/gitlab 9007199254740992#7', '查询 mygitlab/repo#7', '查看 https://gitlab.example.test/team/project/-/issues/7',
    '查询 https://gitlab.example.test:8443/forge/team/project/-/issues/7']) assert.equal(parse(text), undefined, text);
  assert.equal(replyIssueRequest(query, f.connections, { ...actor, negotiated: [] }), undefined);
  f.model.reply = query;
  await f.turn(f.thread, '你好');
  assert.equal(f.latest()?.issue, undefined);
  f.options.replyActions = false;
  await f.turn(f.thread, query);
  assert.equal(f.latest(), undefined);
  assert.deepEqual(f.calls, ['/forge/api/v4/user']);
});

for (const kind of ['brief', 'plan']) test(`Mastra query and ${kind} use GitLab GET, assistant-only history and the original operation`, async t => {
  const f = await fixture(t, kind === 'brief');
  const prompt = await f.turn(f.thread, query);
  assert.equal(prompt.terminal.status, 'completed');
  assert.ok(prompt.calls[0].tools.includes('bot_gitlab_read'));
  const source = f.latest();
  assert.equal(source.kind, 'query');
  const first = await f.invoke('query');
  assert.equal(first.terminal.status, 'completed', JSON.stringify(first.terminal));
  assert.match(first.terminal.text, /导出清单/);
  assert.doesNotMatch(first.terminal.text, /^\/close|@all/m);
  assert.equal(f.latest().operation.originRef, source.originRef);
  assert.equal(f.latest().issue.issueId, 91);
  assert.equal(f.latest().kind, 'result');
  const next = await f.invoke(kind);
  assert.equal(next.terminal.status, 'completed');
  assert.match(next.terminal.text, kind === 'brief' ? /需求简报/ : /建议计划/);
  assert.equal(f.latest().kind, kind);
  assert.equal(f.latest().operation.operationId, f.options.replyAction.operationId);
  assert.equal(f.latest().source.sourceMessageId, next.terminal.assistantMessageId);
  assert.equal(f.engine.readTaskText(f.scope, next.terminal.assistantMessageId), null);
  assert.equal(f.engine.readReplyText(f.scope, next.terminal.assistantMessageId), next.terminal.text);
  assert.equal(f.model.calls.length, 1);
  assert.equal(f.calls.length, 3);
  const db = new DatabaseSync(join(f.f.dir, 'mastra.sqlite'), { readOnly: true });
  try {
    const messages = db.prepare('SELECT role,content FROM mastra_messages WHERE thread_id=?').all(f.thread);
    assert.equal(messages.filter(m => m.role === 'user').length, 1);
    assert.equal(messages.filter(m => JSON.parse(m.content).metadata?.origin === 'action').length, 2);
  } finally { db.close(); }
});

for (const direct of [false, true]) {
  for (const path of ['team/project', 'other/repo']) {
    test(`R4 ${direct ? 'model tool' : 'dedicated read'} checks ${path} against the numeric project before promotion`, async t => {
      const f = await fixture(t);
      const question = direct ? `查询 GitLab ${path}#7` : `查看 https://gitlab.example.test/forge/${path}/-/issues/7`;
      const request = { action: 'get_issue', projectId: path, iid: 7 };
      await f.turn(f.thread, question, direct ? { plan: [['bot_gitlab_read', { request }]] } : {});
      const matches = path === f.project.path_with_namespace;
      if (!direct) {
        assert.equal(f.latest().kind, 'query');
        const { terminal } = await f.invoke('query');
        if (!matches) assert.equal(terminal.error.code, 'private/stale');
      }
      assert.deepEqual(f.calls.map(url => decodeURIComponent(url)), ['/forge/api/v4/user',
        `/forge/api/v4/projects/${path}/issues/7`, '/forge/api/v4/projects/23']);
      const result = f.latest();
      if (!matches) {
        assert.equal(result?.issue?.issueId, undefined);
        assert.ok(!['result', 'plan', 'brief'].includes(result?.kind));
        return;
      }
      assert.equal(result.kind, 'result');
      assert.equal(result.issue.projectId, 23);
      assert.equal(result.issue.projectPath, path);
      const kind = direct ? 'brief' : 'plan';
      assert.equal((await f.invoke(kind)).terminal.status, 'completed');
      assert.equal(f.latest().issue.projectPath, path);
      f.project.path_with_namespace = 'transferred/project';
      assert.equal((await f.invoke(kind, result)).terminal.error.code, 'private/stale');
      assert.equal(f.calls.at(-1), '/forge/api/v4/projects/23');
    });
  }
}

test('R4 project evidence requires exact raw path and ID, including when lookup is unavailable', async t => {
  const f = await fixture(t);
  await f.turn(f.thread, '查询 GitLab team/project#7');
  const source = f.latest();
  assert.equal(source.kind, 'query');
  for (const [id, path, projectId] of [[24, 'team/project', 23], [23, ' team/project ', 23], [23, undefined, 23], [23, 'team/project', 99]]) {
    f.project.id = id;
    f.project.path_with_namespace = path;
    f.issue.project_id = projectId;
    assert.equal((await f.invoke('query', source)).terminal.error.code, 'private/stale');
    assert.equal(f.latest()?.issue?.issueId, undefined);
  }
  assert.equal(f.calls.at(-1), '/forge/api/v4/projects/99');
});

test('R4 numeric project mismatch is rejected in both paths, ambiguous instances cannot infer a target', async t => {
  const f = await fixture(t);
  f.issue.project_id = 99;
  await f.turn(f.thread, query, { plan: [read] });
  assert.equal(f.latest().kind, 'query');
  assert.equal((await f.invoke('query')).terminal.error.code, 'private/stale');
  assert.equal(f.latest()?.issue?.issueId, undefined);
  await f.connections.gitlab(actor, { action: 'connect', baseUrl: 'https://other.example.test/forge', accessToken: 'another-test-token' });
  assert.equal(replyIssueRequest('查询 GitLab team/project#7', f.connections, actor), undefined);
  assert.equal(replyIssueRequest(query, f.connections, actor), undefined);
  assert.equal(replyIssueRequest('查看 https://gitlab.example.test/forge/team/project/-/issues/7', f.connections, actor).instanceId,
    f.connection.instanceId);
});

test('Only matching connector evidence advances an issue and stale, revoked or attached reads cannot continue', async t => {
  const f = await fixture(t);
  await f.turn(f.thread, '查询 GitLab 23#8', { plan: [read] });
  assert.equal(f.latest().kind, 'query');
  assert.equal(f.latest().issue.iid, 8);
  await f.turn(f.thread, query, { plan: [read] });
  const result = f.latest();
  assert.equal(result.kind, 'result');
  f.issue.updated_at = '2026-10-03T00:00:00Z';
  assert.equal((await f.invoke('plan')).terminal.error.code, 'private/stale');
  f.options.attachments = [{ attachmentId: 'not-sent', sha256: 'abc' }];
  await assert.rejects(f.invoke('brief', result), { code: 'permission/denied' });
  delete f.options.attachments;
  await f.connections.gitlab(actor, { action: 'disconnect', instanceId: f.connection.instanceId, revision: f.connection.revision });
  assert.equal((await f.invoke('brief', result)).terminal.error.code, 'connector/conflict');
  assert.equal(f.calls.length, 4);
});

test('Dynamic discovery cannot manufacture reply parameters from the model-selected service or reply text', async t => {
  const f = await fixture(t);
  f.model.reply = query;
  const response = await f.turn(f.thread, '帮我查一下库存', { steps: [[['bot_discover_capabilities', { query }]], [read]] });
  assert.equal(response.terminal.status, 'completed');
  assert.deepEqual(response.calls[0].tools, ['bot_discover_capabilities']);
  assert.deepEqual(response.calls[1].tools, ['bot_gitlab_read']);
  assert.equal(f.latest()?.issue, undefined);
  assert.equal(f.calls.length, 2);
});

test('Stopping an action before GET releases the account without model usage or synthetic messages', async t => {
  const f = await fixture(t);
  await f.turn(f.thread, query);
  const { originRef, issue } = f.latest();
  const usage = () => f.f.ledger.getDailyUsage(actor.botId, actor.accountId).tokensUsed;
  const before = usage();
  const replyAction = { kind: 'query', originRef, issue, operationId: `op_${randomBytes(16).toString('base64url')}` };
  const controller = new AbortController();
  const events = [];
  for await (const event of f.engine.sendTurnStream({ ...f.options, scope: f.scope, threadId: f.thread,
    turnId: 'turn_stopped', requestId: 'req_stopped', signal: controller.signal, text: '查询需求', replyAction })) {
    events.push(event);
    if (event.type === 'tool_progress') controller.abort();
  }
  assert.equal(events.at(-1).status, 'cancelled');
  assert.equal(f.f.ledger.getActiveTurn(actor.botId, actor.accountId), null);
  assert.equal(f.engine.readTaskText(f.scope, 'user:turn_stopped'), null);
  assert.equal(f.engine.readReplyText(f.scope, 'action:turn_stopped'), null);
  assert.equal(usage(), before);
  assert.equal(f.calls.length, 1);
  assert.equal(f.model.calls.length, 1);
});

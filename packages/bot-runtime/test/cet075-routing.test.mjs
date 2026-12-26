import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_BOT_ACCOUNT_QUOTAS, isBotPrivateReview } from '@dsh-mobile/protocol';
import { reviewBrowserAction } from '../lib/auto-review/index.js';
import { normalizeUsage, validateBotRuntimeConfig } from '../lib/index.js';
import { LocalReviewAccess } from '../lib/review-access.js';
import { scriptedModel, setup } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const worker = 'mock/p7-engine';
const selected = 'mock/other';
const key = `lr_${'a'.repeat(32)}`;
const reference = `local-review/${key}`;
const node = { mode: 'smart', route: 'node' };
const userIntent = '在 GitLab 项目中查询本周分给我的未关闭议题';
const project = 'team/private-project';
const action = { action: 'click', ref: 'e155' };
const usage = { inputTokens: 17, outputTokens: 11, totalTokens: 28 };
const allow = '{"decision":"allow","reason":"low_risk"}';
const reply = (text = allow) => ({ finishReason: 'stop', content: [{ type: 'text', text }], warnings: [] });
const evidence = () => ({ ...action, kind: 'paginate', field: 'page', value: '2', origin: 'https://gitlab.com', project,
  projectHash: createHash('sha256').update(`/${project}/-/issues`).digest('hex'), tabId: randomUUID(), token: randomUUID(),
  targetHash: 'b'.repeat(64), expiresAt: Date.now() + 60_000 });

function fixture(patch = {}) {
  const calls = [];
  const options = {
    preference: node, routing: true, forceManual: false, shadow: false, signal: new AbortController().signal,
    evidence: evidence(), action, userIntent, effectiveModel: worker, allowedModels: [worker, selected],
    modelCatalog: { hasModel: () => true }, normalizeUsage, assertAccess() {},
    resolveModel: id => ({ ...scriptedModel(), doGenerate: async input => {
      calls.push([id, input.maxOutputTokens]);
      return { ...reply(), usage };
    } }),
    bindLocal: () => ({ key, version: 'v1', revision: 2, valid: () => true, generate: async input => {
      calls.push([key, input.prompt]);
      return { output: reply(), usage };
    } }),
    ...patch,
  };
  return { options, calls };
}

test('CET-075 routes only the explicitly selected reviewer, including both legacy preference shapes', async () => {
  for (const [preference, expected] of [
    [{ mode: 'smart' }, worker], [{ mode: 'smart', reviewModelId: selected }, selected],
    [{ mode: 'smart', reviewModelId: worker }, worker], [{ mode: 'smart', route: 'current' }, worker],
    [{ mode: 'smart', route: 'selected', reviewModelId: selected }, selected],
  ]) {
    for (const routing of [true, false]) {
      const { options, calls } = fixture({ preference, routing });
      const result = await reviewBrowserAction(options);
      assert.equal(result.decision, 'allow');
      assert.equal(result.reviewModelId, expected);
      assert.deepEqual(calls, [[expected, 64]]);
    }
  }
  const { options, calls } = fixture();
  const result = await reviewBrowserAction(options);
  assert.equal(result.decision, 'allow');
  assert.equal(result.reviewModelId, reference);
  assert.deepEqual(result.usage, usage);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [[key, { intent: { resource: 'gitlab_issues', scope: 'assigned_to_me', state: 'opened' },
    operation: 'click', kind: 'paginate', field: 'page' }]]);
});

test('CET-075 missing permission, old peer, sensitive intent and conflicting selections never fall back', async () => {
  for (const patch of [
    { routing: false }, { routing: undefined }, { bindLocal: () => undefined }, { bindLocal: undefined }, { bindLocal: () => worker },
    { preference: undefined }, { preference: { mode: 'manual' } }, { forceManual: true }, { evidence: undefined },
    { preference: { ...node, reviewModelId: worker } }, { preference: { mode: 'smart', route: 'selected' } },
    { preference: { mode: 'smart', route: 'selected', reviewModelId: worker } }, { effectiveModel: reference },
    { preference: { mode: 'smart', reviewModelId: reference }, allowedModels: [worker, reference] },
    { preference: { mode: 'smart', route: 'selected', reviewModelId: selected }, allowedModels: [worker] },
    { userIntent: '查看 GitLab 议题并提交评论' }, { userIntent: '查看 GitLab 议题，每一步都需要我确认' },
    { assertAccess() { throw Error('revoked'); } }, { signal: AbortSignal.abort() },
  ]) {
    const { options, calls } = fixture(patch);
    assert.equal((await reviewBrowserAction(options)).decision, 'manual');
    assert.deepEqual(calls, []);
  }
});

test('CET-075 malformed, truncated, over-budget and tool-bearing outputs retain usage and never approve', async () => {
  for (const [output, tokens = usage] of [
    [reply('{"decision":"allow","reason":"low_risk","reason":"low_risk"}')],
    [reply('{"decision":"allow","reason":"uncertain"}')], [reply('{"decision":"allow","reason":"low_risk","extra":true}')],
    [{ ...reply(), finishReason: 'length' }], [{ ...reply(), content: [...reply().content, { type: 'tool-call' }] }],
    [reply(), { inputTokens: 17, outputTokens: 65, totalTokens: 82 }],
  ]) {
    const { options, calls } = fixture();
    const local = options.bindLocal();
    options.bindLocal = () => ({ ...local, generate: async () => { calls.push(key); return { output, usage: tokens }; } });
    const result = await reviewBrowserAction(options);
    assert.equal(result.decision, 'manual');
    assert.equal(result.reason, 'invalid_output');
    assert.deepEqual(result.usage, tokens);
    assert.deepEqual(calls, [key]);
  }
});

test('CET-075 a late node reply cannot override the three-second deadline or cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const reason of ['timeout', 'cancelled']) {
    const controller = new AbortController();
    const { options, calls } = fixture({ signal: controller.signal });
    const local = options.bindLocal();
    const pending = Promise.withResolvers();
    options.bindLocal = () => ({ ...local, generate: ({ signal }) => { calls.push(signal); return pending.promise; } });
    const result = reviewBrowserAction(options);
    if (reason === 'timeout') t.mock.timers.tick(3000);
    else controller.abort();
    assert.equal((await result).reason, reason);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].reason.name, reason === 'timeout' ? 'TimeoutError' : 'AbortError');
    pending.resolve({ output: reply(), usage });
  }
});

async function runApproval(t, scenario) {
  const accountId = `acc_${Buffer.alloc(16, 1).toString('base64url')}`;
  const botId = 'chrome';
  const stage = scenario === 'shadow' ? 'shadow' : scenario === 'off' ? false : 'enforce';
  const dataDir = mkdtempSync(join(tmpdir(), 'cet075-routing-'));
  const config = validateBotRuntimeConfig({ dataDir, nodeId: 'bn_0123456789abcdef0123456789abcdef',
    platformId: IDS.platformId, platformOrigin: 'https://platform.example.com', systemPrompt: 'test',
    privateChat: { records: true, approval: true, autoReview: stage },
    models: [{ id: worker }], providers: { mock: { providerId: 'mock', api: 'chat' } },
    computer: { enabled: true, ownerAccountId: accountId, authToken: randomBytes(32).toString('hex') } });
  const policy = { nodeStatus: 'enabled', nodeApproval: 'approved', nodeEpoch: 1, policyRevision: 7,
    localReview: { revision: 6, enabled: true, reviewerKey: key, accountIds: [accountId] } };
  const calls = [], writes = [], metered = [];
  const disconnected = new AbortController();
  const proof = evidence();
  const revoke = () => { policy.localReview.revision++; };
  const localReview = new LocalReviewAccess({ loadFreshPolicy: () => ({ ok: true, policy }), autoReviewStage: () => stage },
    () => true, { ready: () => true, bind: (id, effectiveModel) => {
      assert.equal(id, key);
      assert.equal(effectiveModel, worker);
      return { key, version: 'v1', valid: () => true, generate: async input => {
        calls.push(input);
        if (scenario === 'during') revoke();
        if (scenario === 'disconnect') disconnected.abort();
        if (scenario === 'error') throw new Error('private provider detail');
        return { output: reply(), usage: scenario === 'unmetered' ? undefined : usage };
      } };
    } });
  const computerBridge = { daemonId: 'mac', browserGeneration: 1, browserReady: true, controlMode: 'idle', async browser({ input }) {
    if (!input.approved) {
      if (scenario === 'quota') ledger.recordAccountTokenUsage(accountId, DEFAULT_BOT_ACCOUNT_QUOTAS.maxDailyTokens);
      return { result: { approvalRequired: true, host: 'gitlab.com', label: '下一页', reason: '翻页', evidence: proof } };
    }
    writes.push(input);
    if (scenario === 'sent') { revoke(); return { result: { error: true, code: 'computer/timeout' } }; }
    return { result: { ok: true } };
  } };
  const { f: { ledger }, engine, model, turn, scope } = await setup(t, { spaces: false,
    engineOptions: { config, computerBridge, localReview, mastraDbPath: ':memory:', onTurnUsage: event => metered.push(event) },
    turnOptions: { privateRecords: true, privateApproval: true, assertAccess() {},
      autoReview: { stage: stage || 'enforce', routing: scenario !== 'old', disconnected: disconnected.signal } },
    scopeOptions: { botId, accountId, permissions: { computer: true } } });
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const operationId = 'op_chrome';
  const definition = ledger.beginPersonalOperation({ schemaVersion: 1, platformId: IDS.platformId, nodeId: config.nodeId, botId,
    ownerAccountId: accountId, operationId, revision: 1, issuedAt: Date.now(), expiresAt: Date.now() + 60000,
    change: { type: 'upsert', displayName: 'Chrome', avatar: null } }, operationId);
  ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: 'applied', error: null,
    descriptor: { botId, displayName: 'Chrome', description: '', avatar: null, status: 'enabled',
      definitionRevision: 1, allowedModels: [worker], capabilityPacks: ['core'] } });
  engine.loadPersonalBot(definition);
  ledger.setGrantStatus(botId, accountId, 'enabled', 1);
  ledger.setBotComputerSettings(botId, accountId, { expectedRevision: 1, autoReview: scenario === 'manual' ? { mode: 'manual' } : node });
  const threadId = ledger.threads.createThread(botId, accountId, 'test').threadId;
  const actor = scope(threadId);
  if (['commit', 'dispatch', 'offline'].includes(scenario)) {
    const method = scenario === 'commit' ? 'createConfirmation' : 'consumeConfirmation';
    const original = ledger[method].bind(ledger);
    t.mock.method(ledger, method, (...args) => {
      const row = original(...args);
      if (scenario === 'offline') computerBridge.browserReady = false;
      else revoke();
      return row;
    });
  }
  const chatReview = t.mock.method(model, 'doGenerate');
  const stream = model.doStream;
  model.doStream = options => {
    const requestId = JSON.stringify(options.prompt).match(/requestId.{1,10}?([a-f0-9-]{36})/)?.[1];
    if (requestId && model.calls.length === 1) model.steps = [[['bot_computer_browser_confirm', { requestId }]]];
    return stream(options);
  };
  const result = await turn(threadId, userIntent, { plan: [['bot_computer_browser', action]], onApproval: async ({ confirmation }) => {
    const { confirmId, turnId, toolCallId, argsDigest } = confirmation;
    await engine.respondConfirmation({ scope: actor, confirmId, turnId, toolCallId, argsDigest, decision: { approved: false } });
    return true;
  } });
  assert.equal(result.terminal.status, 'completed', JSON.stringify(result.terminal));
  assert.equal(chatReview.mock.callCount(), 0);
  const { cards } = ledger.privateRecords.records(actor, { schemaVersion: 1, threadId, filter: 'all' }, () => true, 'peer', Date.now());
  assert.equal(cards.length, 1);
  const [card] = cards;
  const audit = ledger.listAudit().filter(entry => entry.subject === card.confirmId);
  for (const value of [project, proof.token, proof.ref, userIntent, proof.tabId, 'private provider detail']) {
    assert.equal(JSON.stringify([calls, audit]).includes(value), false);
  }
  assert.equal(ledger.getAccountDailyUsage(accountId).turnsCount, 1);
  return { result, calls, writes, audit, card, metered, ledger, accountId, engine, actor };
}

for (const scenario of ['allow', 'unmetered', 'dispatch', 'offline', 'sent']) {
  test(`CET-075 node decision ${scenario} keeps attribution and charges the same turn once`, async t => {
    const { result, calls, writes, audit, card, metered, ledger, accountId, engine, actor } = await runApproval(t, scenario);
    assert.equal(calls.length, 1);
    const skipped = scenario === 'dispatch' || scenario === 'offline';
    assert.equal(writes.length, skipped ? 0 : 1);
    assert.equal(result.confirmations.length, 0);
    assert.equal(card.decision, 'approved');
    assert.equal(card.execution, skipped ? 'not_executed' : scenario === 'sent' ? 'unknown' : 'succeeded');
    assert.equal(isBotPrivateReview(card.review), true);
    assert.equal(card.review.route, 'node');
    assert.equal(card.review.reviewModelId, reference);
    assert.ok(audit.some(a => a.outcome === `${reference}@v1`));
    assert.ok(audit.some(a => a.outcome === `node:r6:low_risk:${card.review.elapsedMs}ms:tokens=${scenario === 'unmetered' ? 'unknown' : '17+11=28'}`));
    assert.equal(metered.length, 1);
    const expected = metered[0].usage.totalTokens + (scenario === 'unmetered' ? 0 : usage.totalTokens);
    assert.equal(result.terminal.usage.totalTokens, expected);
    assert.equal(ledger.getAccountDailyUsage(accountId).tokensUsed, expected);
    assert.equal(ledger.getTurnById(card.turnId).usage.totalTokens, expected);
    for (const id of [reference, key, `mock/${key}`]) {
      assert.throws(() => engine.resolveModelConfig(actor.botId, id, accountId), { code: 'turn/model-not-allowed' });
      assert.throws(() => engine.resolveTurnModel({ ...actor, allowedModels: [worker, id] }, id), { code: 'turn/model-not-allowed' });
    }
  });
}

for (const [scenario, reason, count] of [
  ['old', 'unsupported', 0], ['off', undefined, 0], ['manual', 'manual', 0], ['quota', 'ineligible', 0],
  ['shadow', 'low_risk', 1], ['during', 'revoked', 1], ['disconnect', 'revoked', 1], ['commit', 'stale', 1], ['error', 'unavailable', 1],
]) test(`CET-075 ${scenario} keeps one pending card for a human, without fallback`, async t => {
  const { calls, writes, result, card } = await runApproval(t, scenario);
  assert.equal(calls.length, count);
  assert.deepEqual(writes, []);
  assert.equal(result.confirmations.length, 1);
  assert.equal(result.confirmations[0].confirmId, card.confirmId);
  assert.equal(card.decision, 'declined');
  assert.equal(card.execution, 'not_executed');
  assert.equal(card.review?.reason, reason);
  if (scenario !== 'off') assert.equal(card.review.source, 'human');
  if (scenario !== 'manual') assert.equal(card.review?.scopeId, undefined);
});

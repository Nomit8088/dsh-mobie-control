import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validateBotRuntimeConfig } from '../lib/index.js';
import { setup } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const click = { action: 'click', ref: 'e2' };
const secret = 'secret-value-41569';
const accountId = `acc_${Buffer.alloc(16, 1).toString('base64url')}`;
const botId = 'chrome';
for (const [name, input, label, outcome, result, legacy = false] of [
  ['legacy select summary', { action: 'select', ref: 'e2', text: 'admin' }, '权限', 'succeeded', { ok: true }, true],
  ['legacy sensitive fill', { action: 'fill', ref: 'e2', text: secret }, '密码', null, null, true],
  ['legacy truncated label', click, '提交'.repeat(50), null, null, true],
  ['legacy redacted label', { action: 'click', ref: 'e12' }, 'Pay\nTOKEN=secret', null, null, true],
  ['select shows the exact option', { action: 'select', ref: 'e2', text: 'admin' }, '权限', 'succeeded', { ok: true }],
  ['sensitive fill', { action: 'fill', ref: 'e2', text: secret }, '密码'],
  ['sensitive type', { action: 'type', text: secret }, '验证码'],
  ['page echoes input', { action: 'fill', ref: 'e2', text: secret }, `密码 ${secret}`],
  ['sensitive option', { action: 'select', ref: 'e2', text: secret }, '令牌'],
  ['fallback label', { action: 'select', ref: 'e2', text: 'admin' }, 'select'],
  ['unidentified key target', { action: 'press', key: 'Enter' }, 'Enter'],
  ['missing target', click, ''],
  ['takeover and release', click, '提交', 'not_executed'],
  ['explicit failure', click, '提交', 'failed', { ok: false }],
  ['lost response', click, '提交', 'unknown', { error: true, code: 'computer/timeout' }],
  ['missing result evidence', click, '提交', 'unknown', {}],
  ['daemon success', click, '提交', 'succeeded', { tabId: 'example', title: '结果', url: 'https://example.org/' }],
]) test(`private Chrome approval: ${name}`, async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'browser-review-'));
  const config = validateBotRuntimeConfig({ dataDir, nodeId: 'bn_0123456789abcdef0123456789abcdef',
    platformId: IDS.platformId, platformOrigin: 'https://platform.example.com', systemPrompt: 'test',
    models: [{ id: 'mock/p7-engine' }], providers: { mock: { providerId: 'mock', api: 'chat' } },
    computer: { enabled: true, ownerAccountId: accountId, authToken: randomBytes(32).toString('hex') } });
  const writes = [];
  const computerBridge = { browserReady: true, async browser({ input }) {
    if (!input.approved) return { result: { approvalRequired: true, label, ...(label.startsWith('Pay')
      ? { host: 'shop.example', reason: 'Submit order' } : { host: 'example.org', reason: `Confirm ${label}` }) } };
    writes.push(input);
    return { result };
  } };
  const { f: { ledger }, engine, turn, model, scope } = await setup(t, { spaces: false, engineOptions: { config, computerBridge },
    scopeOptions: { accountId, botId, permissions: { computer: true } }, turnOptions: { privateRecords: !legacy, privateApproval: !legacy, assertAccess() {} } });
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const operationId = 'op_chrome';
  ledger.beginPersonalOperation({ schemaVersion: 1, platformId: IDS.platformId, nodeId: config.nodeId, botId,
    ownerAccountId: accountId, operationId, revision: 1, issuedAt: Date.now(), expiresAt: Date.now() + 60000,
    change: { type: 'upsert', displayName: 'Chrome', avatar: null } }, operationId);
  ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: 'applied', error: null,
    descriptor: { botId, displayName: 'Chrome', description: '', avatar: null, status: 'enabled',
      definitionRevision: 1, allowedModels: [], capabilityPacks: ['core'] } });
  engine.loadPersonalBot(ledger.listPersonalBotDefinitions().find(d => d.botId === botId));
  ledger.setGrantStatus(botId, accountId, 'enabled', 1);
  ledger.setBotComputerSettings(botId, accountId, { enabled: true });
  const threadId = ledger.threads.createThread(botId, accountId, 'test').threadId;
  const ctx = { scope: scope(threadId), signal: new AbortController().signal, assertAccess() {} };
  const stream = model.doStream;
  model.doStream = options => {
    const requestId = JSON.stringify(options.prompt).match(/requestId.{1,10}?([a-f0-9-]{36})/)?.[1];
    if (requestId && model.calls.length === 1) model.steps = [[['bot_computer_browser_confirm', { requestId }]]];
    return stream(options);
  };
  const records = ledger.privateRecords;
  const run = await turn(threadId, 'use Chrome', { plan: [['bot_computer_browser', input]], onApproval: async ({ confirmation }) => {
    const { confirmId, turnId, toolCallId, argsDigest } = confirmation;
    const args = { schemaVersion: 1, threadId, confirmId, turnId, toolCallId, argsDigest, expectedRevision: 1,
      operationId: `op_${randomBytes(16).toString('base64url')}`, decision: { approved: true, grantScope: 'once' } };
    if (legacy) {
      assert.equal(records.card(ctx.scope, confirmId), undefined);
      if (label.startsWith('Pay')) {
        assert.deepEqual(confirmation.argsPreview, { action: 'click', ref: 'e12', host: 'shop.example', label: 'Pay TOKEN=[REDACTED]' });
        assert.doesNotMatch(JSON.stringify(confirmation), /secret/);
      }
      if (outcome) assert.match(confirmation.summary, /权限.*admin/);
      else {
        await assert.rejects(engine.respondConfirmation({ ...args, scope: ctx.scope }), { code: 'private/stale' });
        args.decision = { approved: false };
      }
      await engine.respondConfirmation({ ...args, scope: ctx.scope });
      return true;
    }
    const details = await engine.privateDetails(ctx, args);
    assert.doesNotMatch(JSON.stringify([details, confirmation, records.outbox()]), new RegExp(secret));
    assert.equal(details.complete, !!outcome);
    if (!outcome) {
      await assert.rejects(engine.decidePrivate(ctx, args), { code: 'private/stale' });
      await assert.rejects(engine.respondConfirmation({ ...args, scope: ctx.scope }), { code: 'private/stale' });
      args.decision = { approved: false };
    }
    if (input.action === 'select' && outcome) {
      assert.ok(details.details.some(d => d.value === 'admin'));
      assert.ok(details.details.some(d => d.value === '权限'));
    }
    if (outcome === 'not_executed') {
      engine.onComputerTakeover();
      const wait = engine.waitForComputerTakeoverRelease.bind(engine);
      t.mock.method(engine, 'waitForComputerTakeoverRelease', (...args) => {
        const waiting = wait(...args);
        engine.onComputerRelease();
        return waiting;
      });
    }
    await engine.decidePrivate(ctx, args);
    return true;
  } });
  assert.equal(run.confirmations.length, 1);
  assert.doesNotMatch(JSON.stringify(run.events), new RegExp(secret));
  assert.deepEqual(writes, !outcome || outcome === 'not_executed' ? [] : [{ ...input, approved: true }]);
  if (legacy) return;
  const { confirmId, toolCallId } = run.confirmations[0];
  const history = records.records(ctx.scope, { schemaVersion: 1, threadId, filter: 'all' }, () => true, 'peer', Date.now());
  const details = await engine.privateDetails(ctx, { schemaVersion: 1, threadId, confirmId });
  for (const card of [records.card(ctx.scope, confirmId), details.card, history.cards[0]]) {
    assert.equal(card.decision, outcome ? 'approved' : 'declined');
    assert.equal(card.execution, outcome ?? 'not_executed');
  }
  assert.equal(history.operations[0].steps.find(s => s.toolCallId === toolCallId).state,
    !outcome || outcome === 'not_executed' ? 'stopped' : outcome);
  const progress = run.events.filter(event => event.type === 'tool_progress' && event.toolCallId === toolCallId);
  assert.equal(progress.some(event => event.phase === 'completed'), outcome === 'succeeded', JSON.stringify(progress));
  if (outcome === 'failed') assert.equal(progress.at(-1).phase, 'failed');
});

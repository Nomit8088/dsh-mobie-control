import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { setup } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const operation = () => `op_${randomBytes(16).toString('base64url')}`;
const cases = [
  ['gmail', '发邮件给 user@example.com', { action: 'send', to: 'user@example.com', subject: '验收', body: '原版' }, 'body', '终版'],
  ['calendar', '创建主日历日程', { action: 'create_event', start: '2027-01-03T10:00:00Z', end: '2027-01-03T11:00:00Z', summary: '验收' }, 'summary', '验收改期'],
  ['calendar', '调整主日历日程', { action: 'update_event', eventId: 'event1', summary: '验收改期' }, 'attendees', 'new@example.org'],
  ['drive', '在 Google Drive 创建文件', { action: 'create_file', name: 'review.txt', content: '原版' }, 'content', '终版'],
];
for (const [service, text, args, key, value] of cases) test(`V3 ${service} ${args.action} 先改稿再授权，原版本和重复提交不能执行`, async t => {
  const writes = [];
  const event = { id: 'event1', summary: '验收', etag: 'prior', attendees: ['old@example.org'],
    start: '2027-01-03T10:00:00Z', end: '2027-01-03T11:00:00Z' };
  const mock = {
    allowedActions: [args.action],
    inspectEvent: async () => event,
    resolveSnapshot: action => ({ service, generation: 'v1', effectiveActions: [action], slotRevision: 1 }),
    executeWrite: async (request, options) => { options.beforeOutbound(); writes.push(request); return [{ id: 'receipt', title: '验收', excerpt: '' }]; },
  };
  const h = await setup(t, { spaces: false, scopeOptions: { permissions: { connectors: true } }, turnOptions: {
    privateRecords: true, privateApproval: true, assertAccess() {}, google: {
      services: [service], isAvailable: () => true, execute: async () => [], [`${service}Write`]: mock,
    },
  } });
  const threadId = h.f.ledger.threads.createThread(IDS.botId, IDS.accountId, text).threadId;
  const ctx = { scope: h.scope(threadId), revisions: true, signal: new AbortController().signal, assertAccess() {} };
  const op = { schemaVersion: 1, threadId };
  let settled;
  const result = await h.turn(threadId, text, { steps: [[[`bot_google_${service}_write`, args]]], onApproval: async ({ confirmation }, engine) => {
    const { confirmId, turnId, toolCallId, argsDigest } = confirmation;
    const topic = { ...op, confirmId };
    const previous = { ...topic, turnId, toolCallId, argsDigest, expectedRevision: 1 };
    const legacy = await engine.privateDetails({ ...ctx, revisions: false }, topic);
    assert.equal(legacy.editable, undefined);
    const initial = await engine.privateDetails(ctx, topic);
    assert.equal(initial.editable.find(item => item.key === key).value, key === 'attendees' ? event.attendees[0] : args[key]);
    const changes = [{ key, value }];
    await assert.rejects(engine.revisePrivate({ ...ctx, revisions: false }, { ...previous, changes }), { code: 'capability/unavailable' });
    await assert.rejects(engine.revisePrivate(ctx, { ...previous, changes: [{ key: 'title', value }] }), { code: 'protocol/args-invalid' });
    if (key === 'attendees') {
      assert.equal(initial.editable.find(item => item.key === 'start').value, event.start);
      await assert.rejects(engine.revisePrivate(ctx, { ...previous, changes: [{ key, value: 'invalid' }] }), { code: 'protocol/args-invalid' });
      event.etag = 'changed';
      await assert.rejects(engine.revisePrivate(ctx, { ...previous, changes }), { code: 'private/stale' });
      assert.deepEqual(await engine.privateDetails(ctx, topic), initial);
      event.etag = 'prior';
    }
    const next = await engine.revisePrivate(ctx, { ...previous, changes });
    assert.equal(next.card.revision, 2);
    assert.equal(next.card.confirmId, confirmId);
    assert.equal(next.card.expiresAt, initial.card.expiresAt);
    assert.notEqual(next.card.argsDigest, argsDigest);
    assert.equal(next.card.decision, 'pending');
    assert.equal(next.editable.find(item => item.key === key).value, value);
    assert.ok(next.details.some(item => item.value === value));
    await assert.rejects(engine.revisePrivate(ctx, { ...previous, changes }), { code: 'private/stale' });
    const decide = { ...previous, operationId: operation(), decision: { approved: true, grantScope: 'once' } };
    await assert.rejects(engine.decidePrivate(ctx, decide), { code: 'confirm/mismatch' });
    assert.equal(writes.length, 0);
    const permit = { ...decide, operationId: operation(), argsDigest: next.card.argsDigest, expectedRevision: 2 };
    settled = await engine.decidePrivate(ctx, permit);
    assert.equal(settled.card.decision, 'approved');
    assert.equal(settled.card.execution, 'waiting');
    assert.deepEqual(await engine.decidePrivate(ctx, permit), settled);
    return true;
  } });
  assert.ok(settled, JSON.stringify(result.events));
  assert.deepEqual(writes.map(r => r[key]), [key === 'attendees' ? [value] : value], JSON.stringify(result.events));
  if (key === 'attendees') {
    assert.equal(writes[0].ifMatch, event.etag);
    assert.equal(writes[0].id, event.id);
    assert.equal(writes[0].sendUpdates, 'none');
  }
});

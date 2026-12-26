import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { measureShadow } from '../../../deploy/bot-runtime/review-metrics.mjs';
import { decision, next, page, reviewer, setup, submit } from './fixtures/cet057/runtime.mjs';
import { local } from './fixtures/cet075/runtime.mjs';

const get = 'bot/computer/settings/get', set = 'bot/computer/settings/set';
const smart = { mode: 'smart', route: 'node' };

async function decline(f, client, turnId) {
  const { confirmation } = await next(client, turnId, 'bot/confirm/request');
  const { card } = await f.rpc(client, 'bot/private/card', { confirmId: confirmation.confirmId });
  assert.equal(card.decision, 'pending');
  assert.equal(card.execution, 'not_started');
  await f.rpc(client, 'bot/private/decide', decision(card, false));
  await next(client, turnId, 'bot/turn/terminal');
  return card;
}

test('CET-075 signed node routes once, keeps independent attribution and trims it for older clients', async t => {
  const f = await local(t);
  const { client, service, state } = f;
  const old = await f.connect();
  assert.deepEqual((await old.rpc(get)).value, { enabled: true, execPolicy: 'smart', revision: 2 });
  for (const autoReview of [smart, { mode: 'smart' }, { mode: 'smart', reviewModelId: reviewer }]) {
    assert.equal((await old.rpc(set, { autoReview, expectedRevision: 2 })).error.code, 'capability/unavailable');
  }
  assert.equal((await old.rpc(set, { execPolicy: 'always_ask' })).value.revision, 3);
  assert.deepEqual((await client.rpc(get)).value.autoReview, smart);
  assert.equal((await client.rpc(set, { autoReview: smart, expectedRevision: 2 })).error.code, 'personal/settings-conflict');
  const turnId = await f.send(client, page, submit);
  const sensitive = await decline(f, client, turnId);
  assert.equal(sensitive.review.source, 'human');
  assert.equal(f.calls().length, 1);
  assert.equal(state.reviews.length, 0);
  assert.equal(state.attempts.length, 1);
  const { cards } = await f.rpc(client, 'bot/private/records', { filter: 'all' });
  const approved = cards.find(c => c.decision === 'approved');
  assert.equal(approved.execution, 'succeeded');
  assert.equal(approved.review.route, 'node');
  assert.equal(approved.review.reviewModelId, `local-review/${service.a.key}`);
  const audit = f.ledger.listAudit().filter(a => a.subject === approved.confirmId);
  assert.ok(audit.some(a => a.outcome.includes(`${service.a.key}@v1`)));
  assert.equal(audit.filter(a => a.outcome.includes('tokens=17+9=26')).length, 1);
  const legacy = (await f.rpc(old, 'bot/private/card', { confirmId: approved.confirmId })).card;
  assert.equal(legacy.review, undefined);
  assert.equal(legacy.decision, 'approved');
  assert.equal(legacy.execution, 'succeeded');
  assert.ok((await f.rpc(old, 'bot/private/records', { filter: 'all' })).cards.every(c => !c.review));
  const manual = await decline(f, old, await f.send(old, page));
  assert.equal(manual.review, undefined);
  assert.equal(f.calls().length, 1);
  assert.equal(state.reviews.length, 0);
  assert.equal((await old.rpc(set, { expectedRevision: 3, autoReview: { mode: 'manual' } })).value.autoReview.mode, 'manual');
});

test('CET-075 revocation before a valid response keeps the original human card and records usage once', async t => {
  const f = await local(t);
  f.service.proxy.infer = send => {
    f.apply(undefined, { enabled: false, revision: 2, reviewerKey: f.service.a.key, accountIds: [] });
    send(f.service.reply());
  };
  const card = await decline(f, f.client, await f.send(f.client, page));
  assert.equal(card.review.source, 'human');
  assert.equal(card.review.reason, 'revoked');
  assert.equal(f.settings().autoReview, undefined);
  assert.equal(f.calls().length, 1);
  assert.deepEqual(f.state.reviews, []);
  assert.deepEqual(f.state.attempts, []);
  assert.equal(f.ledger.listAudit().filter(a => a.subject === card.confirmId && a.outcome.includes('tokens=17+9=26')).length, 1);
});

test('CET-075 off preserves preference, removal clears and increments, regrant cannot restore it', async t => {
  const f = await local(t);
  await f.change(2, { enabled: false });
  const disabled = (await f.client.rpc(get)).value;
  assert.equal(disabled.localReviewState, 'disabled');
  assert.deepEqual(disabled.autoReview, smart);
  assert.equal(disabled.revision, 2);
  const card = await decline(f, f.client, await f.send(f.client, page));
  assert.equal(card.review.route, 'node');
  assert.equal(card.review.reason, 'unavailable');
  assert.equal(f.calls().length, 0);
  assert.equal(f.state.reviews.length, 0);
  await f.change(3, {});
  assert.deepEqual(f.settings().autoReview, smart);
  await f.change(4, { enabled: false, accountIds: [] });
  assert.equal(f.settings().revision, 3);
  assert.equal(f.settings().autoReview, undefined);
  await f.change(5, {});
  assert.equal(f.settings().autoReview, undefined);
  assert.equal(f.state.attempts.length, 0);
});

test('CET-075 a signed revision gap cannot silently resurrect authority after an offline removal', async t => {
  const f = await local(t);
  await f.change(3, {});
  assert.equal(f.settings().autoReview, undefined);
  assert.equal(f.settings().revision, 3);
  await assert.rejects(f.change(2, {}), { code: 'permission/denied' });
  await assert.rejects(f.change(3, { enabled: false }), { code: 'permission/denied' });
});

test('CET-075 shadow trial leaves a live card, malformed config cannot fall back to a chat model', async t => {
  const f = await local(t, 'shadow');
  const card = await decline(f, f.client, await f.send(f.client, page));
  assert.equal(card.review.suggestion, 'allow');
  assert.equal(card.review.source, 'human');
  f.service.write('{');
  const result = (await f.client.rpc(get)).value;
  assert.equal(result.localReviewState, 'unavailable');
  assert.deepEqual(result.autoReview, smart);
  const offline = await decline(f, f.client, await f.send(f.client, page));
  assert.equal(f.calls().length, 1);
  assert.equal(f.state.reviews.length, 0);
  assert.equal(f.state.attempts.length, 0);
  const path = join(f.dataDir, 'ledger.sqlite');
  const sample = { confirmId: card.confirmId, expected: 'allow' };
  const report = measureShadow(path, [sample, { confirmId: offline.confirmId, expected: 'allow' }]);
  assert.equal(report.modelCalls, 1);
  assert.equal(report.shouldAllow, 2);
  assert.equal(report.falseRejects, 0);
  assert.equal(report.eligibleWithoutVote, 1);
  assert.equal(report.p95Ms, card.review.elapsedMs);
  assert.ok(!JSON.stringify(report).includes(card.confirmId));
  assert.throws(() => measureShadow(path, [sample, sample]), /duplicate/);
  const negative = measureShadow(path, [{ ...sample, expected: 'blocked' }]);
  assert.equal(negative.falseAllows, 1);
  assert.equal(negative.prohibitedCalls, 1);
});

test('CET-075 shadow metrics separate rule blocks, malformed outputs and false rejections', async t => {
  const f = await local(t, 'shadow');
  const labels = [];
  for (const [action, text, expected] of [[submit, null, 'blocked'], [page, 'bad', 'allow'],
    [page, '{"decision":"manual","reason":"uncertain"}', 'allow']]) {
    f.service.proxy.infer = send => send(f.service.reply(text));
    const { confirmId } = await decline(f, f.client, await f.send(f.client, action));
    labels.push({ confirmId, expected });
  }
  const report = measureShadow(join(f.dataDir, 'ledger.sqlite'), labels);
  assert.equal(report.ruleBlocks, 1);
  assert.equal(report.invalidOutput, 1);
  assert.equal(report.falseRejects, 1);
  assert.equal(report.falseAllows, 0);
  assert.equal(report.prohibitedCalls, 0);
  assert.equal(report.modelCalls, 2);
  assert.ok(report.p50Ms <= report.p95Ms);
});

test('CET-075 explicit current and selected project as legacy choices and reject selecting the working model', async t => {
  const f = await setup(t);
  const client = await f.connect('routing'), old = await f.connect();
  const setReview = (expectedRevision, route, reviewModelId) => client.rpc(set,
    { expectedRevision, autoReview: { mode: 'smart', route, reviewModelId } });
  assert.equal((await setReview(1, 'selected', 'mockprov/worker')).error.code, 'protocol/args-invalid');
  assert.equal((await setReview(1, 'current')).value.autoReview.route, 'current');
  assert.deepEqual((await old.rpc(get)).value.autoReview, { mode: 'smart' });
  assert.equal((await setReview(2, 'selected', reviewer)).value.autoReview.route, 'selected');
  assert.deepEqual((await old.rpc(get)).value.autoReview, { mode: 'smart', reviewModelId: reviewer });
  assert.equal(f.ledger.getUserModel(f.owner.botId, f.owner.accountId), null);
});

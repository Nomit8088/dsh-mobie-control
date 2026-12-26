import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { parseBotComputerSettings } from '@dsh-mobile/protocol';
import { decision, filter, next, page, reviewer, setup, submit } from './fixtures/cet057/runtime.mjs';

const get = 'bot/computer/settings/get';
const set = 'bot/computer/settings/set';
const smart = { expectedRevision: 1, autoReview: { mode: 'smart', reviewModelId: reviewer } };

async function enable(client) {
  const updated = await client.rpc(set, smart);
  assert.ok(updated.ok, JSON.stringify(updated.error));
  assert.deepEqual(parseBotComputerSettings(updated.value), { enabled: true, execPolicy: 'smart', revision: 2, autoReview: smart.autoReview });
  assert.deepEqual((await client.rpc(get)).value, updated.value);
}

async function pending(client, turnId, rpc) {
  const { confirmation } = await next(client, turnId, 'bot/confirm/request');
  const { card } = await rpc(client, 'bot/private/card', { confirmId: confirmation.confirmId });
  assert.equal(card.turnId, turnId);
  assert.equal(card.decision, 'pending');
  assert.equal(card.execution, 'not_started');
  return card;
}

async function decline(client, card, rpc) {
  const answer = await rpc(client, 'bot/private/decide', decision(card, false));
  assert.equal(answer.card.decision, 'declined');
  await next(client, card.turnId, 'bot/turn/terminal');
}

test('CET-057: settings require negotiation, a current revision and an account-authorized model', async t => {
  const { connect, send, state, rpc, settings, revokeReviewer, restoreReviewer } = await setup(t);
  const client = await connect();
  const old = await connect(false);
  assert.equal((await client.rpc(get)).value.revision, 1);
  assert.equal((await old.rpc(set, smart)).error.code, 'capability/unavailable');
  const denied = await client.rpc(set, { ...smart, autoReview: { ...smart.autoReview, reviewModelId: 'mockprov/unassigned' } });
  assert.equal(denied.error.code, 'turn/model-not-allowed');
  await enable(client);
  assert.equal((await client.rpc(set, smart)).error.code, 'personal/settings-conflict');
  assert.deepEqual((await old.rpc(get)).value, { enabled: true, execPolicy: 'smart', revision: 2 });
  const card = await pending(old, await send(old, page), rpc);
  assert.equal(card.review, undefined);
  await decline(old, card, rpc);
  assert.deepEqual(state.reviews, []);
  assert.deepEqual(state.attempts, []);
  revokeReviewer();
  const cleared = { enabled: true, execPolicy: 'smart', revision: 3 };
  assert.deepEqual(settings(), cleared);
  restoreReviewer();
  const restored = await connect();
  assert.deepEqual((await restored.rpc(get)).value, cleared);
});

test('CET-057: two clients decide once, reconnect reconciles a lost Mac receipt without repeating the action', async t => {
  const { state, connect, send, rpc } = await setup(t);
  state.execute = () => undefined; // Drop the reverse socket after receiving the approved command.
  const first = await connect();
  const turnId = await send(first, submit);
  const { confirmation } = await next(first, turnId, 'bot/confirm/request');
  const second = await connect();
  const { card, complete } = await rpc(second, 'bot/private/card', { confirmId: confirmation.confirmId });
  assert.equal(complete, true);
  assert.equal(card.decision, 'pending');
  assert.deepEqual(state.attempts, []);
  const args = decision(card, true);
  const results = await Promise.all([first, second].map(client => rpc(client, 'bot/private/decide', args)));
  assert.ok(results.every(r => r.card.decision === 'approved'));
  assert.equal((await first.waitForFrame(f => f.t === 'bot/turn/terminal' && f.turnId === turnId)).status, 'cancelled');
  first.close();
  second.close();
  const reconnected = await connect();
  const lookup = await rpc(reconnected, 'bot/private/lookup', { namespace: 'decide', operationId: args.operationId });
  assert.deepEqual(lookup.ref, { kind: 'card', confirmId: card.confirmId });
  const history = await rpc(reconnected, 'bot/private/records', { filter: 'all' });
  assert.equal(history.cards.length, 1);
  assert.equal(history.cards[0].decision, 'approved');
  assert.equal(history.cards[0].execution, 'unknown');
  assert.equal(history.operations[0].steps.find(s => s.toolCallId === card.toolCallId).state, 'unknown');
  assert.deepEqual(state.probes, [submit]);
  assert.deepEqual(state.attempts, [{ ...submit, approved: true }]);
  assert.deepEqual(state.reviews, []);
});

test('CET-057: smart review filters and pages, then requires a human for submission in the same turn', async t => {
  const { state, connect, send, rpc, ledger } = await setup(t);
  const client = await connect();
  await enable(client);
  const turnId = await send(client, filter, page, submit);
  const manual = await pending(client, turnId, rpc);
  assert.deepEqual(state.probes, [filter, page, submit]);
  assert.equal(manual.review.source, 'human');
  assert.equal(manual.needsSecondCheck, true);
  assert.equal(state.reviews.length, 2);
  assert.deepEqual(state.attempts, [filter, page].map((input, i) => ({ ...input, approved: true, approvalToken: state.targets[i].token })));
  for (const request of state.reviews) {
    assert.equal(request.tools, undefined);
    assert.notEqual(request.stream, true);
    assert.deepEqual(request.messages.map(m => m.role), ['system', 'user']);
    assert.doesNotMatch(JSON.stringify(request), /分给我的未关闭议题|group\/project|下一页|议题状态|approvalToken/);
  }
  await decline(client, manual, rpc);
  assert.equal(state.attempts.length, 2);
  const history = await rpc(client, 'bot/private/records', { filter: 'all' });
  assert.equal(history.cards.length, 3);
  assert.equal(history.cards.find(c => c.confirmId === manual.confirmId).decision, 'declined');
  const old = await connect(false);
  assert.equal(state.targets.length, 2);
  for (const target of state.targets) {
    const card = history.cards.find(c => c.review?.targetHash === target.targetHash);
    assert.equal(card.turnId, turnId);
    assert.equal(card.review.source, 'ai');
    assert.equal(card.review.reviewModelId, reviewer);
    assert.equal(card.review.reason, 'low_risk');
    assert.equal(card.review.kind, target.kind);
    assert.equal(card.decision, 'approved');
    assert.equal(card.execution, 'succeeded');
    assert.ok(ledger.listAudit().some(entry => entry.event === 'capability.computer.browser_review'
      && entry.subject === card.confirmId && entry.outcome === 'enforce:ai:low_risk'));
    const key = { confirmId: card.confirmId };
    assert.equal((await rpc(old, 'bot/private/card', key)).card.review, undefined);
    assert.deepEqual((await rpc(client, 'bot/private/card', key)).card.review, card.review);
    assert.ok(!JSON.stringify([history, state.workerPrompts, state.reviews, ledger.listAudit()]).includes(target.token));
  }
  assert.ok((await rpc(old, 'bot/private/records', { filter: 'all' })).cards.every(c => !c.review));
});

for (const [scenario, reason, response] of [
  ['shadow', 'low_risk', '{"decision":"allow","reason":"low_risk"}'],
  ['manual recommendation', 'uncertain', '{"decision":"manual","reason":"uncertain"}'],
  ['invalid output', 'invalid_output', '{"decision":"allow","reason":"low_risk","tool":"write"}'],
  ['timeout', 'timeout', undefined],
]) test(`CET-057: ${scenario} leaves the original card for human review`, async t => {
  const { state, connect, send, rpc, threadId } = await setup(t, scenario === 'shadow' ? 'shadow' : 'enforce');
  const client = await connect();
  await enable(client);
  state.review = () => response;
  const card = await pending(client, await send(client, page), rpc);
  assert.equal(state.reviews.length, 1);
  assert.equal(card.review.source, 'human');
  assert.equal(card.review.reason, reason);
  assert.equal(card.review.suggestion, scenario === 'shadow' ? 'allow' : 'manual');
  assert.equal((await rpc(client, 'bot/private/trust', { turnId: card.turnId, action: 'get' })).trust, undefined);
  const grant = await client.rpc('bot/private/trust', { schemaVersion: 1, threadId, turnId: card.turnId, action: 'grant', scopeId: 'stale' });
  assert.equal(grant.error.code, 'private/stale');
  assert.deepEqual(state.attempts, []);
  await decline(client, card, rpc);
  assert.deepEqual(state.attempts, []);
});

test('CET-057: disconnecting the sender stops the review and restores only the pending card', async t => {
  const { connect, state, send, rpc, threadId } = await setup(t);
  const sender = await connect();
  await enable(sender);
  const disconnected = once(sender.ws, 'close', { signal: AbortSignal.timeout(12_000) });
  state.review = () => sender.close();
  const turnId = await send(sender, page);
  await disconnected;
  const current = await connect();
  const sub = await current.rpc('bot/turn/subscribe', { threadId, turnId, afterSeq: 0 });
  assert.equal(sub.ok, true, JSON.stringify(sub.error));
  const card = await pending(current, turnId, rpc);
  assert.equal(card.review.source, 'human');
  assert.equal(card.review.reason, 'revoked');
  assert.deepEqual((await rpc(current, 'bot/private/records', { filter: 'pending' })).cards, [card]);
  await decline(current, card, rpc);
  assert.equal(state.reviews.length, 1);
  assert.deepEqual(state.probes, [page]);
  assert.deepEqual(state.attempts, []);
});

test('CET-057: an active paging grant cannot cover a filter change or the next turn', async t => {
  const { state, connect, send, rpc } = await setup(t);
  const client = await connect();
  const turnId = await send(client, page, filter);
  const first = await pending(client, turnId, rpc);
  const { scopeId } = first.review;
  assert.equal((await rpc(client, 'bot/private/trust', { turnId, action: 'grant', scopeId })).trust.active, true);
  await rpc(client, 'bot/private/decide', decision(first, true));
  const second = await pending(client, turnId, rpc);
  assert.equal(second.review.source, 'human');
  assert.equal(second.review.reason, 'out_of_scope');
  await decline(client, second, rpc);
  const fresh = await pending(client, await send(client, page), rpc);
  assert.equal(fresh.review.source, 'human');
  assert.notEqual(fresh.review.scopeId, scopeId);
  await decline(client, fresh, rpc);
  assert.deepEqual(state.probes, [page, filter, page]);
  assert.deepEqual(state.attempts, [{ ...page, approved: true, approvalToken: state.targets[0].token }]);
});

for (const revoke of [false, true]) test(`CET-057: ${revoke ? 'revoked' : 'active'} turn trust never authorizes a submission`, async t => {
  const { state, connect, send, rpc, threadId, ledger } = await setup(t);
  const client = await connect();
  const turnId = await send(client, page, page, submit);
  const first = await pending(client, turnId, rpc);
  const method = 'bot/private/trust';
  const { trust } = await rpc(client, method, { turnId, action: 'get' });
  assert.equal(trust.active, false);
  assert.equal(trust.kind, 'paginate');
  assert.equal(trust.projectHash, state.targets[0].projectHash);
  const grant = { turnId, action: 'grant', scopeId: trust.scopeId };
  const stale = await client.rpc(method, { ...grant, threadId, schemaVersion: 1, scopeId: 'stale' });
  assert.equal(stale.error.code, 'private/stale');
  assert.equal((await rpc(client, method, grant)).trust.active, true);
  if (revoke) assert.equal((await rpc(client, method, { ...grant, action: 'revoke' })).trust, undefined);
  assert.deepEqual(state.attempts, []);
  await rpc(client, 'bot/private/decide', decision(first, true));
  if (revoke) {
    const second = await pending(client, turnId, rpc);
    assert.equal(second.review.source, 'human');
    assert.equal(state.attempts.length, 1);
    await rpc(client, 'bot/private/decide', decision(second, true));
  }
  const write = await pending(client, turnId, rpc);
  assert.deepEqual(state.probes, [page, page, submit]);
  assert.equal(write.review.source, 'human');
  assert.equal(write.needsSecondCheck, true);
  await decline(client, write, rpc);
  const { cards } = await rpc(client, 'bot/private/records', { filter: 'all' });
  assert.equal(cards.length, 3);
  const second = cards.find(c => c.review.targetHash === state.targets[1].targetHash);
  assert.equal(second.review.source, revoke ? 'human' : 'trust');
  if (!revoke) assert.equal(second.review.scopeId, trust.scopeId);
  assert.equal(second.execution, 'succeeded');
  assert.deepEqual(state.reviews, []);
  assert.deepEqual(state.attempts, state.targets.map(target => ({ ...page, approved: true, approvalToken: target.token })));
  const audit = ledger.listAudit().filter(a => a.event === 'capability.computer.browser_trust');
  assert.deepEqual(audit.map(a => a.outcome).reverse(), revoke ? ['grant', 'revoke'] : ['grant']);
  assert.equal((await rpc(client, method, { turnId, action: 'get' })).trust, undefined);
});

for (const [code, execution, step] of [
  ['computer/invalid-argument', 'not_executed', 'stopped'],
  ['computer/unavailable', 'unknown', 'unknown'],
]) test(`CET-057: ${code} after an automatic approval records ${execution} and never resends`, async t => {
  const { state, connect, send, rpc } = await setup(t);
  const client = await connect();
  await enable(client);
  state.execute = () => ({ ok: false, error: { code, message: 'no receipt' } });
  const turnId = await send(client, page);
  await next(client, turnId, 'bot/turn/terminal');
  const reconnected = await connect();
  const { cards, operations } = await rpc(reconnected, 'bot/private/records', { filter: 'all' });
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.review.source, 'ai');
  assert.equal(card.decision, 'approved');
  assert.equal(card.execution, execution);
  assert.equal(operations[0].steps.find(s => s.toolCallId === card.toolCallId).state, step);
  assert.equal((await rpc(reconnected, 'bot/private/card', { confirmId: card.confirmId })).card.execution, execution);
  assert.deepEqual(state.probes, [page]);
  assert.deepEqual(state.attempts, [{ ...page, approved: true, approvalToken: state.targets[0].token }]);
});

test('CET-057: malformed or mismatched evidence cannot reach the reviewer or authorize a click', async t => {
  const { state, connect, send, rpc } = await setup(t);
  const client = await connect();
  await enable(client);
  for (const patch of [{ token: 'bad-token' }, { ref: 'e8' }, { expiresAt: 1 }]) {
    state.evidence = evidence => ({ ...evidence, ...patch });
    const card = await pending(client, await send(client, page), rpc);
    assert.equal(card.review.source, 'human');
    await decline(client, card, rpc);
  }
  assert.deepEqual(state.reviews, []);
  assert.deepEqual(state.attempts, []);
});

test('CET-057: signed reviewer revocation before its allow response wins', async t => {
  const { state, connect, send, rpc, revokeReviewer, settings, ledger, threadId } = await setup(t);
  const client = await connect();
  await enable(client);
  state.review = () => {
    revokeReviewer();
    return '{"decision":"allow","reason":"low_risk"}';
  };
  const turnId = await send(client, page);
  const revoked = await client.waitForFrame(f => f.t === 'bot/access/revoked', 12_000);
  assert.equal(revoked.reason, 'grant_disabled');
  assert.equal(state.reviews.length, 1);
  assert.equal(settings().autoReview, undefined);
  const current = await connect();
  const { requestId } = ledger.getTurnById(turnId);
  await t.waitFor(async () => {
    const status = await current.rpc('bot/turn/status', { threadId, requestId });
    assert.equal(status.value?.turnId, turnId);
    assert.ok(['cancelled', 'failed'].includes(status.value.status), JSON.stringify(status));
  });
  const card = await pending(current, await send(current, page), rpc);
  assert.equal(card.review.source, 'human');
  assert.equal(card.review.mode, 'manual');
  await decline(current, card, rpc);
  assert.equal(state.reviews.length, 1);
  assert.deepEqual(state.attempts, []);
});

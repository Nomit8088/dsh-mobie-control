import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { BrowserManager } from '../../mac-computer-daemon/lib/browser-manager.js';
import { decision, next, reviewer, setup } from './fixtures/cet057/runtime.mjs';
import { local } from './fixtures/cet075/runtime.mjs';

for (const node of [false, true]) test(`${node ? 'CET-075' : 'CET-057'}: real Chrome and signed runtime page nine times, then stop for human review`, {
  skip: process.env.CETUS_TEST_REAL_CHROME !== '1', timeout: 60_000,
}, async t => {
  const launch = chromium.launchPersistentContext.bind(chromium);
  const requests = [];
  t.mock.method(chromium, 'launchPersistentContext', async (...args) => {
    const context = await launch(...args);
    await context.setOffline(true);
    await context.route('**/*', route => {
      const req = route.request();
      requests.push([req.method(), req.url()]);
      const page = Number(new URL(req.url()).searchParams.get('page') ?? 1);
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
        <button type="button" data-href="?page=${page + 1}">Next page</button>
        <button type="submit">Publish comment</button>
        <script>document.addEventListener('click', () => fetch('/comment', {method:'POST'}))</script>` });
    });
    return context;
  });
  let manager;
  t.after(async () => manager?.close());
  const f = node ? await local(t) : await setup(t);
  const { state, owner, dataDir, connect, send, rpc } = f;
  manager = new BrowserManager({ rootDir: dataDir, width: 1280, height: 800 });
  const url = 'https://gitlab.com/group/project/-/issues';
  await manager.run(owner, { action: 'open', url });
  const read = async index => ({ action: 'click', ref: (await manager.run(owner, { action: 'snapshot' })).elements[index].ref });
  // A navigation invalidates the previous DOM references. Feed the worker only the next live ref.
  state.browser = { async run(scope, input) {
    const result = await manager.run(scope, input);
    if (input.approved) state.actions.push(await read(requests.length < 10 ? 0 : 1));
    return result;
  } };
  const client = f.client ?? await connect();
  if (!node) {
    const updated = await client.rpc('bot/computer/settings/set', { expectedRevision: 1, autoReview: { mode: 'smart', reviewModelId: reviewer } });
    assert.ok(updated.ok);
  }
  const turnId = await send(client, await read(0));
  const { confirmation } = await next(client, turnId, 'bot/confirm/request');
  const { card } = await rpc(client, 'bot/private/card', { confirmId: confirmation.confirmId });
  assert.equal(card.review.source, 'human');
  assert.equal(card.needsSecondCheck, true);
  await rpc(client, 'bot/private/decide', decision(card, false));
  await next(client, turnId, 'bot/turn/terminal');
  const { cards } = await rpc(client, 'bot/private/records', { filter: 'all' });
  assert.equal(cards.length, 10);
  assert.equal(cards.filter(c => c.review.source === 'ai' && c.execution === 'succeeded').length, 9);
  assert.equal(cards.find(c => c.confirmId === card.confirmId).decision, 'declined');
  assert.equal(state.reviews.length, node ? 0 : 9);
  if (node) {
    assert.equal(f.calls().length, 9);
    assert.equal(cards.filter(c => c.review.reviewModelId === `local-review/${f.service.a.key}`).length, 9);
    assert.ok(!JSON.stringify(f.calls()).includes('group/project'));
  }
  const tokens = state.targets.map(target => target.token);
  assert.equal(new Set(tokens).size, 9);
  assert.deepEqual(state.attempts.map(input => input.approvalToken), tokens);
  const visible = JSON.stringify([cards, state.workerPrompts, state.reviews, f.calls?.()]);
  for (const token of tokens) assert.ok(!visible.includes(token));
  assert.deepEqual(requests, Array.from({ length: 10 }, (_, i) => ['GET', i ? `${url}?page=${i + 1}` : url]));
});

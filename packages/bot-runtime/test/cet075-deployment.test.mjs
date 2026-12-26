import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { decision, next, page } from './fixtures/cet057/runtime.mjs';
import { connected, nodeId } from './fixtures/cet075/runtime.mjs';

test('CET-075 same WSS client chats through host install, model replacement, outage and uninstall', {
  skip: process.platform === 'win32', timeout: 75_000,
}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'c75-'));
  const config = join(root, 'cfg');
  mkdirSync(config, { mode: 0o700 });
  const bot = join(config, 'bots.json');
  writeFileSync(bot, JSON.stringify({ nodeId, models: [{ id: 'mockprov/worker' }] }), { mode: 0o600 });
  const inventory = [1, 2].map(n => ({ name: `private-review:v${n}`, digest: String(n).repeat(64) }));
  const calls = [];
  const upstream = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: inventory }));
    assert.equal(req.url, '/api/chat');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { model, messages } = JSON.parse(raw);
    const intent = JSON.parse(messages[1].content).intent;
    calls.push([model, intent.scope ? 'business' : 'preflight']);
    res.end(JSON.stringify({ model, done: true, done_reason: 'stop', prompt_eval_count: 12, eval_count: 7,
      message: { role: 'assistant', content: '{"decision":"allow","reason":"low_risk"}' } }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve));
  const cli = fileURLToPath(new URL('../../../deploy/bot-runtime/review.sh', import.meta.url));
  const run = async (...args) => JSON.parse((await promisify(execFile)('/bin/sh', [cli, ...args], {
    timeout: 15_000, env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
      CETUS_REVIEW_DIR: join(root, 'state'), BOT_CONFIG_PATH: bot },
  })).stdout);
  t.after(async () => {
    try { await run('stop'); } finally { upstream.close(); rmSync(root, { recursive: true, force: true }); }
  });
  const f = await connected(t, 'enforce', join(config, 'review.json'), () => ({
    revision: 0, enabled: false, reviewerKey: null, accountIds: [],
  }), 'private-review');
  const { client, state } = f;
  const initial = f.runtime.modelCatalog.listModels();
  const chat = async (...actions) => {
    await next(client, await f.send(client, ...actions), 'bot/turn/terminal');
    assert.deepEqual(f.runtime.modelCatalog.listModels(), initial);
    assert.deepEqual(state.reviews, []);
  };
  const select = async (revision, key) => {
    await f.change(revision, { enabled: true, reviewerKey: key, accountIds: [f.owner.accountId] });
    await t.waitFor(async () => assert.equal((await client.rpc('bot/computer/settings/get')).value.localReviewState, 'ready'),
      { timeout: 10_000, interval: 100 });
  };
  const model = index => ['--model', inventory[index].name, '--sha256', inventory[index].digest,
    '--version', `v${index + 1}`, '--name', 'Local'];
  assert.equal((await run('status')).state, 'absent');
  await chat();
  assert.deepEqual(calls, []);
  const [one] = await Promise.all([run('install', '--engine', 'ollama', '--reuse-port', String(upstream.address().port),
    '--isolated', '--target', 'loopback', '--port', port, ...model(0)), chat()]);
  await select(1, one.models[0].key);
  const smart = { mode: 'smart', route: 'node' };
  assert.deepEqual((await client.rpc('bot/computer/settings/set', { expectedRevision: 1, autoReview: smart })).value.autoReview, smart);
  await chat(page);
  const [two] = await Promise.all([run('model', ...model(1)), chat()]);
  assert.equal(two.models[0].key, one.models[0].key);
  await select(2, two.models[1].key);
  await chat(page);
  await run('stop');
  const stalled = await f.send(client, page);
  const { confirmation } = await next(client, stalled, 'bot/confirm/request');
  const { card } = await f.rpc(client, 'bot/private/card', { confirmId: confirmation.confirmId });
  assert.equal(card.review.source, 'human');
  await f.rpc(client, 'bot/private/decide', decision(card, false));
  await next(client, stalled, 'bot/turn/terminal');
  await f.change(3, { enabled: false, reviewerKey: two.models[1].key, accountIds: [f.owner.accountId] });
  await Promise.all([run('uninstall'), chat()]);
  await chat();
  assert.deepEqual(f.settings().autoReview, smart);
  assert.equal(state.attempts.length, 2);
  assert.deepEqual(calls, inventory.flatMap(m => [[m.name, 'preflight'], [m.name, 'business']]));
  const { cards } = await f.rpc(client, 'bot/private/records', { filter: 'all' });
  for (const { key } of two.models) assert.ok(cards.some(c => c.execution === 'succeeded' && c.review.reviewModelId === `local-review/${key}`));
});

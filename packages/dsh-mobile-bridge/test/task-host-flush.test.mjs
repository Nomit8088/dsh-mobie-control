import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runningBotTurn } from './fixtures/task-stop.mjs';

for (const result of [false, undefined]) test(`session flush ${result} cannot confirm a queued follow-up`, async t => {
  const { agent, env, dsh, m, sid } = await runningBotTurn(t);
  agent.finishTurn();
  assert.equal((await env.status(m)).phase, 'completed');
  const second = env.message('ws', sid, 'second', { revision: 2 });
  let flushes = 0;
  dsh.sessionStore.flush = async () => { flushes++; return result; };
  const receipt = await env.submit(second).catch(() => undefined);
  assert.equal(flushes, 1);
  assert.notEqual(receipt?.phase, 'accepted');
  assert.equal(env.record(second).state, 'held');
  await env.submit(second).catch(() => undefined);
  assert.equal(dsh.counts.prompt, 2);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { runningBotTurn, openHost, recovered, stops, NO_STOP } from './fixtures/task-stop.mjs';

async function next(t) {
  const f = await runningBotTurn(t);
  f.agent.finishTurn();
  assert.equal((await f.env.status(f.m)).phase, 'completed');
  return { ...f, second: f.env.message('ws', f.sid, 'second', { revision: 2 }) };
}

test('H9 an existing identical request cannot be adopted through duplicate accepted', async t => {
  const { agent, env, dsh, second } = await next(t);
  const c = second.cmd;
  const id = `task_${taskHash([c.platformId,c.accountId,c.nodeId,c.botId,c.spaceId,c.hostId,c.taskId,c.commandId])}`;
  agent.enqueue(id, second.payload.messages[0].text);
  agent.startTurn();
  agent.finishTurn();
  dsh.sessionController.prompt = async req => {
    assert.equal(req.requestId, id);
    dsh.counts.prompt++;
    return { accepted: true };
  };
  await env.submit(second).catch(() => undefined);
  const receipt = await env.status(second);
  console.log('duplicate', dsh.counts, receipt?.phase);
  assert.notEqual(receipt?.phase, 'completed');
  assert.equal(dsh.counts.prompt, 1);
  assert.equal(env.requestId(second), undefined);
});

for (const fault of ['replaced tail', 'rewritten step']) test(`H9 restart rejects ${fault} even with consistent seq`, async t => {
  const f = await runningBotTurn(t);
  const { agent, env, m, state, dsh } = f;
  agent.enqueue('owner', 'personal');
  assert.equal((await env.status(m)).phase, 'running');
  env.close();
  agent.finishTurn();
  agent.startTurn();
  const log = agent.session.snapshotEvents();
  if (fault === 'replaced tail') {
    log.splice(5, 1);
    log.splice(log.findIndex(e => e.type === 'turn/end') + 1);
    log.forEach((e, i) => { e.seq = i; });
  }
  else log.find(e => e.type === 'step/start').data.step++;
  Object.defineProperty(agent.session, 'seq', { value: log.length });
  agent.session.snapshotEvents = () => structuredClone(log);
  const cold = openHost(t, f);
  await recovered(cold);
  state.grantEpoch++;
  await cold.host.reconcileGrants();
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(agent.active.rpcId, 'owner');
  assert.equal(cold.host.stopDiagnostics()[0]?.possiblyRunning, true);
});

test('H9 a queue identity rewritten while flushing cannot become a completed turn', async t => {
  const { agent, env, dsh, second } = await next(t);
  const flush = dsh.sessionStore.flush;
  dsh.sessionStore.flush = async session => {
    agent.inbox.nextTurn[0].id = 'replacement';
    return flush(session);
  };
  await env.submit(second).catch(() => undefined);
  agent.startTurn();
  agent.finishTurn();
  assert.notEqual((await env.status(second))?.phase, 'completed');
  assert.equal(env.record(second).state, 'held');
  assert.equal(dsh.counts.prompt, 2);
});

for (const fault of ['lost tail', 'replaced session']) test(`H9 queued withdrawal rejects ${fault}`, async t => {
  const { agent, env, dsh, state, second } = await next(t);
  assert.equal((await env.submit(second)).phase, 'accepted');
  const cut = agent.session.snapshotEvents();
  agent.enqueue('owner', 'personal');
  assert.equal((await env.status(second)).phase, 'queued');
  if (fault === 'lost tail') {
    Object.defineProperty(agent.session, 'seq', { value: cut.length });
    agent.session.snapshotEvents = () => structuredClone(cut);
  } else {
    const replacement = { ...agent.session };
    dsh.sessionStore.get = () => replacement;
  }
  state.grantEpoch++;
  await env.host.reconcileGrants();
  assert.equal(dsh.counts.inboxRemove, 0);
  assert.equal(agent.inbox.nextTurn.length, 2);
  assert.equal(env.record(second).state, 'held');
  assert.deepEqual(stops(dsh), NO_STOP);
});

for (const mode of ['live', 'restart', 'proto changed', 'array changed']) test(`H9 JSON prefix ${mode}`, async t => {
  const f = await runningBotTurn(t);
  const { agent, env, m, dsh } = f;
  const snapshot = agent.session.snapshotEvents;
  let changed = false;
  agent.session.snapshotEvents = () => {
    const events = snapshot();
    const step = events.find(e => e.type === 'step/start');
    Object.defineProperty(step.data, '__proto__', { enumerable: true, value: changed && mode === 'proto changed' ? 2 : 1 });
    step.data.list = changed && mode === 'array changed' ? [2, 1] : [1, 2];
    if (!changed) return events;
    return JSON.parse(JSON.stringify(events, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).reverse()) : value));
  };
  assert.equal((await env.status(m)).phase, 'running');
  changed = true;
  agent.finishTurn();
  let active = env;
  if (mode === 'restart') {
    env.close();
    active = openHost(t, f);
    await recovered(active);
  }
  if (mode.endsWith('changed')) {
    assert.notEqual((await active.status(m))?.phase, 'completed');
    assert.equal(active.record(m).state, 'held');
  } else assert.equal((await active.status(m)).phase, 'completed');
  assert.equal(dsh.counts.prompt, 1);
});

test('H9 synchronous delivery stays pinned while awaiting prompt acknowledgement', async t => {
  const { env, agent, second, dsh } = await next(t);
  dsh.onPrompt(async () => {
    await Promise.resolve();
    agent.inbox.nextTurn[0].id = 'replacement';
  });
  await env.submit(second).catch(() => undefined);
  agent.startTurn();
  agent.finishTurn();
  assert.notEqual((await env.status(second))?.phase, 'completed');
  assert.equal(env.record(second).state, 'held');
  assert.equal(dsh.counts.prompt, 2);
});

test('H9 cold persistence can reorder JSON keys without replaying the request', async t => {
  const f = await runningBotTurn(t);
  const { agent, env, m, dsh } = f;
  assert.equal((await env.status(m)).phase, 'running');
  env.close();
  agent.finishTurn();
  dsh.simulateCrash();
  const open = dsh.sessionPersistence.open;
  dsh.sessionPersistence.open = async (...args) => {
    const handle = await open(...args);
    const read = handle.read;
    handle.read = async () => ({ events: (await read()).events.map(e => Object.fromEntries(Object.entries(e).reverse())) });
    return handle;
  };
  const cold = openHost(t, f);
  await recovered(cold);
  assert.equal((await cold.status(m)).phase, 'completed');
  assert.equal(dsh.counts.prompt, 1);
});

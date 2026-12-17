import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { inspectCordisTaskEvents, buildCanceledInboxClosers } from '../lib/task-cordis-host.js';
import { runningBotTurn, NO_STOP, stops, openHost, recovered } from './fixtures/task-stop.mjs';

const digest = createHash('sha256').update('hello').digest('hex');
const input = { id: 'm', role: 'user', source: { kind: 'user', rpcId: 'r' }, content: [{ type: 'text', text: 'hello' }] };
function history() {
  return [
    ['agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [structuredClone(input)] }],
    ['turn/start', { turn: 3 }],
    ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }],
    ['user/message', structuredClone(input)],
    ['turn/end', { turn: 3, reason: { kind: 'completed' } }],
    ['turn/start', { turn: 4 }],
  ].map(([type, data], seq) => ({ type, data, seq, time: 0 }));
}
for (const [reason, mutate] of Object.entries({
  'no recording': e => e.splice(3, 1),
  'no claim': e => e.splice(2, 1),
  'no insertion': e => e.splice(0, 3, e[1]),
  'duplicate delivery': e => e[0].data.inserted.push(input),
  'prior id collision': e => e[0].data.inserted.unshift({ ...input, source: { kind: 'user', rpcId: 'owner' } }),
  'duplicate recording': e => e.splice(3, 0, structuredClone(e[3])),
  'reused turn': e => e[5].data.turn = 3,
  'nested turn': e => e.splice(1, 0, e.pop()),
  'wrong identity': e => e[3].data.id = 'owner',
  'wrong role': e => e[3].data.role = 'assistant',
  'unexpected attachment': e => e[3].data.content.push({ type: 'file' }),
  'altered outcome': e => e[2].data.outcome = 'moved',
  'canceled before recording': e => e[2].data.outcome = 'canceled',
  'retry': e => e[0].data.inserted[0].source.kind = 'retry',
  'wrong lane': e => e[0].data.target = e[2].data.target = 'next-step',
  'different prompt': e => e[3].data.content[0].text += '!',
})) test(`H8 rejects ${reason}`, () => {
  const events = history();
  mutate(events);
  events.forEach((e, i) => { e.seq = i; });
  assert.equal(inspectCordisTaskEvents(events, 'r', digest).status, 'corrupted');
});

test('H8 target remains the original turn, owner continuation is separate', () => {
  const events = history();
  assert.equal(inspectCordisTaskEvents(events, 'r', digest).turnId, '3');
  assert.equal(inspectCordisTaskEvents(events, 'r', digest).openTurn, 4);
  assert.equal(buildCanceledInboxClosers(events, 'r', digest), null);
  events[0].data.inserted[0].role = 'assistant';
  assert.equal(buildCanceledInboxClosers(events.slice(0, 1), 'r', digest), null);
});

for (const fault of ['short snapshot', 'missing recording', 'reused turn']) test(`H8 stop remains unresolved for ${fault}`, async t => {
  const { agent, state, env, m, dsh, ctl } = await runningBotTurn(t);
  agent.finishTurn();
  agent.enqueue('owner', 'private');
  agent.startTurn();
  const snapshot = agent.session.snapshotEvents;
  agent.session.snapshotEvents = () => {
    const log = snapshot();
    if (fault === 'short snapshot') return log.slice(0, log.findIndex(e => e.type === 'turn/end') + 1);
    if (fault === 'missing recording') log.find(e => e.type === 'user/message').type = 'unknown';
    if (fault === 'reused turn') log.findLast(e => e.type === 'turn/start').data.turn = log.find(e => e.type === 'turn/start').data.turn;
    return log;
  };
  state.grantEpoch++;
  await env.host.reconcileGrants();
  assert.equal(env.host.stopDiagnostics()[0].possiblyRunning, true);
  assert.equal(env.record(m).state, 'held');
  assert.equal(ctl.releases(), 0);
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(dsh.counts.inboxRemove, 0);
  assert.equal(agent.active.rpcId, 'owner');
});

test('H8 lost response, repeated status and restart never replay delivery', async t => {
  const f = await runningBotTurn(t);
  const { agent, env, dsh, m } = f;
  agent.finishTurn();
  await env.status(m);
  const next = env.message('ws', f.sid, 'second', { revision: 2 });
  dsh.onPrompt(() => { throw new Error('lost acknowledgement'); });
  await env.submit(next).catch(() => undefined);
  const id = env.requestId(next);
  assert.ok(id);
  env.close();
  const cold = openHost(t, f);
  await recovered(cold);
  for (let i = 0; i < 2; i++) assert.notEqual((await cold.status(next))?.phase, 'completed');
  assert.equal(cold.requestId(next), id);
  assert.equal(dsh.counts.create, 1);
  assert.equal(dsh.counts.prompt, 2);
  assert.deepEqual(stops(dsh), NO_STOP);
  console.log('H8 lost response', dsh.counts);
});

for (const fault of ['message', 'turn', 'missing history']) test('H8 restart rejects replaced ' + fault, async t => {
  const f = await runningBotTurn(t);
  const { env, agent, m, dsh, state } = f;
  assert.equal((await env.status(m)).phase, 'running');
  env.close();
  agent.finishTurn();
  const snapshot = agent.session.snapshotEvents;
  agent.session.snapshotEvents = () => {
    const events = snapshot();
    if (fault === 'missing history') return [];
    for (const { type, data } of events) {
      if (fault === 'turn' && data.turn !== undefined) data.turn += 1;
      if (fault === 'message' && type === 'user/message') data.id = 'replacement';
      if (fault === 'message' && data.inserted?.length) data.inserted[0].id = 'replacement';
    }
    return events;
  };
  const cold = openHost(t, f);
  await recovered(cold);
  assert.notEqual((await cold.status(m))?.phase, 'completed');
  state.grantEpoch++;
  await cold.host.reconcileGrants();
  assert.equal(cold.record(m).state, 'held');
  assert.equal(dsh.counts.prompt, 1);
  assert.equal(dsh.counts.inboxRemove, 0);
  assert.deepEqual(stops(dsh), NO_STOP);
});

for (const fault of ['no id', 'no access', 'foreign id', 'race', 'lost append']) test('H8 recovery refuses ' + fault, async t => {
  const f = await runningBotTurn(t);
  f.env.close();
  f.dsh.simulateCrash();
  const persistence = f.dsh.sessionPersistence;
  const open = persistence.open;
  let writes = 0;
  persistence.open = async (id, access) => {
    const handle = await open(id, access);
    if (access === 'read') return handle;
    if (fault === 'no id') delete handle.id;
    if (fault === 'no access') delete handle.access;
    if (fault === 'foreign id') handle.id = 'owner';
    const read = handle.read;
    let reads = 0;
    handle.read = async () => {
      const result = await read();
      if (++reads === 2 && fault === 'race') result.events.pop();
      return result;
    };
    handle.append = async () => { writes++; };
    return handle;
  };
  const cold = openHost(t, f);
  const report = await cold.host.recover();
  assert.deepEqual(report.map(row => [row.closed, row.reason]), [[false, 'mismatch']]);
  assert.equal(writes, fault === 'lost append' ? 1 : 0);
  assert.equal(cold.record(f.m).state, 'held');
  assert.deepEqual(stops(f.dsh), NO_STOP);
  assert.equal(f.dsh.counts.prompt, 1);
});

test('H8 legacy database with missing history is not backfilled from a closed flag', async t => {
  const f = await runningBotTurn(t);
  f.env.host.db.exec('DROP TABLE cordis_task_observations; UPDATE cordis_task_ops SET closed=1');
  f.env.close();
  f.agent.session.snapshotEvents = () => [];
  const cold = openHost(t, f);
  await recovered(cold);
  assert.notEqual((await cold.status(f.m))?.phase, 'completed');
  assert.equal(cold.host.db.prepare('SELECT COUNT(*) AS n FROM cordis_task_observations').get().n, 0);
  assert.equal(cold.record(f.m).state, 'held');
});

for (const fault of ['truncated', 'substitution', 'missing cancellation']) test('H8 queued withdrawal ' + fault, async t => {
  const f = await runningBotTurn(t);
  const { agent, env, dsh, state } = f;
  agent.finishTurn();
  await env.status(f.m);
  const m = env.message('ws', f.sid, 'queued', { revision: 2 });
  assert.equal((await env.submit(m)).phase, 'accepted');
  const snapshot = agent.session.snapshotEvents;
  const msg = agent.inbox.nextTurn[0];
  if (fault === 'truncated') {
    const cut = snapshot();
    agent.enqueue('owner', 'private');
    agent.session.snapshotEvents = () => cut;
  } else if (fault === 'substitution') {
    agent.session.snapshotEvents = () => {
      const copy = snapshot();
      agent.inbox.nextTurn[0] = { ...msg, source: { kind: 'user', rpcId: 'owner' } };
      return copy;
    };
  } else {
    agent.inbox.remove = () => true;
  }
  state.grantEpoch++;
  await env.host.reconcileGrants();
  assert.ok(agent.inbox.nextTurn.length);
  assert.equal(dsh.counts.inboxRemove, 0);
  assert.equal(env.record(m).state, 'held');
  assert.equal(env.host.stopDiagnostics().find(r => r.requestId === msg.source.rpcId).possiblyRunning, true);
  assert.deepEqual(stops(dsh), NO_STOP);
  assert.equal(dsh.counts.prompt, 2);
});

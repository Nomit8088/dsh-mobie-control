import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { inspectCordisTaskEvents } from '../lib/task-cordis-host.js';

const message = id => ({ id, role: 'user', source: { kind: 'user', rpcId: id }, content: [{ type: 'text', text: id }] });
const trace = (events, id) => inspectCordisTaskEvents(events, id, createHash('sha256').update(id).digest('hex'));
function run(ids, { batch, steer, turn = 4, duplicate } = {}) {
  const events = [];
  const add = (type, data) => events.push({ type, data, seq: events.length, time: 0 });
  const splice = (target, inserted, removedCount = 0) => add('agent/inbox/spliced', { target, start: 0, inserted, removedCount });
  const items = ids.map(message);
  splice('next-turn', items);
  if (steer) splice('next-step', [message('s1'), message('s2')]);
  add('turn/start', { turn });
  if (steer) splice('next-step', [], 2);
  if (batch) splice('next-turn', [], items.length);
  for (const item of items) {
    if (!batch) splice('next-turn', [], 1);
    if (steer) for (const id of ['s1', 's2']) add('user/message', message(id));
    add('user/message', item);
    if (duplicate) add('user/message', item);
  }
  if (steer) {
    splice('next-step', [message('s3')]);
    splice('next-step', [], 1);
    add('user/message', message('s3'));
  }
  add('turn/end', { turn, reason: { kind: 'completed' } });
  return events;
}

for (const ids of [['owner', 'task'], ['task', 'owner']]) {
  for (const batch of [false, true]) test(`H8-R2 ambiguous ${ids.join(' then ')} batch=${batch}`, () => {
    const events = run(ids, { batch });
    const outcomes = ids.map(id => trace(events, id).status);
    assert.deepEqual(outcomes, ['corrupted', 'corrupted']);
  });
}

test('H8-R2 ordinary next-step batch before initial claim and subsequent steering remain valid', () => {
  const result = trace(run(['task'], { steer: true }), 'task');
  assert.equal(result.status, 'completed');
  assert.equal(result.turnId, '4');
});

test('H8-R2 separate consecutive next-turn claims are valid', () => {
  const events = [...run(['owner']), ...run(['task'], { turn: 5 })];
  events.forEach((event, seq) => { event.seq = seq; });
  assert.equal(trace(events, 'owner').turnId, '4');
  assert.equal(trace(events, 'task').turnId, '5');
});

for (const turn of [0, -1, 2.5, null, '4', NaN]) test(`H8-R2 invalid turn ${turn} (${typeof turn})`, () => {
  assert.equal(trace(run(['task'], { turn }), 'task').status, 'corrupted');
});
for (const type of ['turn/start', 'turn/end']) test(`H8-R2 missing turn on ${type}`, () => {
  const events = run(['task']);
  delete events.find(e => e.type === type).data.turn;
  assert.equal(trace(events, 'task').status, 'corrupted');
});
for (const turn of [3, 4]) test(`H8-R2 invalid later turn ${turn}`, () => {
  const events = [...run(['owner']), ...run(['task'], { turn })];
  events.forEach((event, seq) => { event.seq = seq; });
  assert.equal(trace(events, 'task').status, 'corrupted');
  assert.equal(trace(events, 'owner').status, 'corrupted');
});
test('H8-R2 inherited request and missing fork boundary cannot certify the child', () => {
  const events = run(['task']);
  const cut = events.length;
  events.push({ type: 'session/end-seed', seq: cut, time: 0, data: { inherited: true } });
  const digest = createHash('sha256').update('task').digest('hex');
  assert.equal(inspectCordisTaskEvents(events, 'task', digest, cut).status, 'corrupted');
  assert.equal(trace(events, 'task').status, 'corrupted');
});

test('H8-R2 incomplete snapshots do not certify completion', () => {
  const events = run(['task']);
  assert.equal(trace(events.slice(1), 'task').status, 'corrupted');
  assert.equal(trace(events.slice(0, -1), 'task').status, 'running');
  assert.equal(trace(events.slice(0, -2), 'task').status, 'corrupted');
});

test('H8-R2 a discarded queue entry does not consume the turn claim', () => {
  const events = run(['task']);
  events[0].data.inserted.unshift(message('discarded'));
  events.splice(2, 0, { type: 'agent/inbox/spliced', time: 0,
    data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' } });
  events.forEach((event, seq) => { event.seq = seq; });
  assert.equal(trace(events, 'task').status, 'completed');
  assert.equal(trace(events, 'discarded').status, 'cancelled');
});

test('H8-R2 duplicate user/message cannot certify completion', () => {
  assert.equal(trace(run(['task'], { duplicate: true }), 'task').status, 'corrupted');
});

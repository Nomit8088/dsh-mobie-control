import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_THREADS } from '@dsh-mobile/protocol';
import { PersonalQueue, allowsChange, personalTargets } from '../src/store/personal-queue.ts';
import { createTaskHarness, waitFor, HOST_1, HOST_2 } from './support/bot-task-harness.mjs';

const target = { hostId: HOST_1, sessionId: 's_one' };
const initial = { ...target, state: 'running', revision: 1, reason: '', paused: false, items: [] };
const list = { action: 'list' };
const send = { action: 'enqueue', text: '  继续\n' };
const stop = { action: 'stop' };
const caps = [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_THREADS, BOT_CAP_PERSONAL];

test('personal queue via authenticated BotStore, no managed tasks, validates target, generation and marker', async t => {
  let response = initial;
  const h = await createTaskHarness(t, { caps, markers: { dshDispatch: true, personal: true }, handle(frame, ok) {
    if (frame.method !== 'bot/personal') return false;
    ok(response);
    return true;
  } });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.personalContext());
  const context = h.store.personalContext();
  const signal = new AbortController().signal;
  const load = () => h.store.personalQueue(context, { ...target, ...list }, signal);
  assert.deepEqual({ ...await load() }, initial);
  response = { ...initial, sessionId: 'other' };
  await assert.rejects(load());
  response = { ...initial, hostId: HOST_2 };
  await assert.rejects(load());
  response = { ...initial, items: [{ state: 'waiting', id: 'bad', text: 'x' }] };
  await assert.rejects(load());
  await assert.rejects(h.store.personalQueue(context, { ...target, ...stop }, signal));
  h.bumpGeneration();
  await assert.rejects(load());
  assert.equal(h.rpcCalls.filter(c => c.method === 'bot/personal').length, 4);
  assert.ok(!h.rpcCalls.some(c => c.method.startsWith('bot/task/')));
});

test('personal queue refuses legacy cap echo without handshake marker', async t => {
  const h = await createTaskHarness(t, { caps, markers: { dshDispatch: true } });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === 'connected');
  assert.equal(h.store.personalContext(), null);
});

test('workspace selection deduplicates by host and session, not workspace label', () => {
  const a = { ...target, workspaceName: 'repo', hostName: 'Mac' };
  const b = { ...a, hostId: HOST_2 };
  const c = { ...a, sessionId: 's_two' };
  assert.deepEqual(personalTargets([{ role: 'assistant', dshDispatches: [a,b,c,a] },
    { role: 'user', dshDispatches: [b] }]), [a,c,b]);
});

function fixture(request = () => initial) {
  const calls = [];
  let id = 0, latest;
  const queue = new PersonalQueue(target, async args => { calls.push(args); return request(args); },
    async () => `message_${++id}`, state => { latest = state; });
  return { queue, calls, state: () => latest };
}

test('running session accepts repeated text as distinct intents, deduplicates same in-flight press', async () => {
  const { queue, calls } = fixture();
  await queue.run(list);
  assert.deepEqual(await Promise.all([queue.run(send), queue.run(send)]), [true,false]);
  await queue.run(send);
  assert.deepEqual(calls.slice(1), ['message_1','message_2'].map(id => ({ ...target, ...send, id })));
});

test('stale and offline stop never sent, active stop checks current state and exact revision', async () => {
  let response = initial;
  const { queue, calls } = fixture(() => response);
  assert.equal(await queue.run(stop, 1), false);
  await queue.run(list);
  response = { ...initial, state: 'completed' };
  assert.equal(await queue.run(stop, 1), false);
  response = { ...initial, revision: 2 };
  await queue.run(list);
  assert.equal(await queue.run(stop, 1), false);
  assert.equal(await queue.run(stop, 2), true);
  queue.close();
  assert.equal(await queue.run(stop, 2), false);
  assert.deepEqual(calls.filter(c => c.action !== 'list'), [{...target, ...stop, revision: 2}]);
});

test('reconnect while checking stop and late previous list cannot trigger a write', async () => {
  const pending = Promise.withResolvers();
  let count = 0;
  const { queue, calls } = fixture(() => ++count === 1 ? initial : pending.promise);
  await queue.run(list);
  const action = queue.run(stop, 1);
  queue.close();
  pending.resolve(initial);
  assert.equal(await action, false);
  assert.deepEqual(calls.map(c => c.action), ['list','list']);
});

test('lost reply refresh is read-only and absence is not proof of rejection', async () => {
  const { queue, calls, state } = fixture(req => {
    if (req.action === 'enqueue') throw new Error('lost');
    return initial;
  });
  await queue.run(list);
  await queue.run(send);
  await queue.run(list);
  assert.deepEqual(state().uncertain, [{ id: 'message_1', text: send.text }]);
  assert.deepEqual(calls.map(c => c.action), ['list','enqueue','list']);
});

test('control and edit requests bind the selected revision and only waiting messages may change', async () => {
  const id = 'message_1';
  const waiting = { ...initial, items: [{ id, state: 'waiting', text: 'a' }] };
  const { queue, calls } = fixture(() => waiting);
  await queue.run(list);
  for (const action of [{ action: 'pause' }, {action:'clear'}, { action: 'edit', id, text: 'b' }, {action:'remove', id}]) {
    assert.equal(await queue.run(action, 0), false);
    assert.equal(await queue.run(action, 1), true);
    assert.deepEqual(calls.at(-1), { ...target, ...action, revision: 1 });
  }
  const unknown = { ...waiting, paused: true, items: [{ id, state:'unknown', text:'a' }] };
  assert.equal(allowsChange(unknown, { action:'resume' }), false);
  assert.equal(allowsChange(unknown, { action:'edit', id, text:'new' }), false);
  assert.equal(allowsChange(unknown, { action:'remove', id }), false);
  assert.equal(allowsChange(unknown, { action:'clear' }), false);
});


test('late polling response cannot replace a newer write, lower revisions cannot re-enable stop', async () => {
  const stale = Promise.withResolvers();
  const responses = [initial, stale.promise, { ...initial, revision: 2, state: 'completed' }, initial];
  const { queue, state } = fixture(() => responses.shift());
  await queue.run(list);
  const pending = queue.run(list);
  await queue.run(send);
  stale.resolve(initial);
  assert.equal(await pending, false);
  assert.equal(state().view.state, 'completed');
  assert.equal(await queue.run(list), false);
  assert.equal(state().view, null);
  assert.equal(await queue.run(stop, 1), false);
});

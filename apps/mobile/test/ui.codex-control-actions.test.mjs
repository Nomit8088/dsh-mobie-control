import test from 'node:test';
import assert from 'node:assert/strict';
import { sendNewThreadCommand } from '../src/ui/codex/control-actions.ts';

function fixture(overrides = {}, afterCreate = {}) {
  let state = {
    phase: { kind: 'ready', generation: 1, hostBootId: 'b', since: 0 },
    currentHostId: 'host-1', activeSessionId: 'old-thread',
    creatingSession: false, sending: false, routeName: 'hosts', ...overrides,
  };
  const calls = [];
  return {
    calls,
    actions: {
      getState: () => state,
      createSession: async () => {
        calls.push(['create']);
        state = { ...state, activeSessionId: 'new-thread', routeName: 'chat', ...afterCreate };
        return true;
      },
      sendChatMessage: async (message, mode) => {
        calls.push(['send', state.activeSessionId, message, mode]);
        return true;
      },
    },
  };
}

test('home input creates a fresh thread and queues the prompt instead of steering the recent thread', async () => {
  const { actions, calls } = fixture();
  assert.equal(await sendNewThreadCommand('  new task  ', actions), 'sent');
  assert.deepEqual(calls, [['create'], ['send', 'new-thread', 'new task', 'queue']]);
});

test('empty, offline, and busy inputs never create or send', async () => {
  for (const [message, state, expected] of [
    ['  ', {}, 'empty'],
    ['task', { phase: { kind: 'offline' } }, 'offline'],
    ['task', { currentHostId: null }, 'offline'],
    ['task', { creatingSession: true }, 'busy'],
    ['task', { sending: true }, 'busy'],
  ]) {
    const { actions, calls } = fixture(state);
    assert.equal(await sendNewThreadCommand(message, actions), expected);
    assert.deepEqual(calls, []);
  }
});

test('a successful creation with failed subscription never sends to an old or unopened thread', async () => {
  for (const after of [
    { activeSessionId: 'old-thread' },
    { activeSessionId: null },
    { routeName: 'hosts' },
    { currentHostId: 'host-2' },
    { phase: { kind: 'offline' } },
  ]) {
    const { actions, calls } = fixture({}, after);
    assert.equal(await sendNewThreadCommand('task', actions), 'open_failed');
    assert.deepEqual(calls, [['create']]);
  }
});

test('creation failure never sends a prompt', async () => {
  const { actions, calls } = fixture();
  actions.createSession = async () => false;
  assert.equal(await sendNewThreadCommand('task', actions), 'open_failed');
  assert.deepEqual(calls, []);
});

test('send failure is reported without automatically creating or retrying again', async () => {
  const { actions, calls } = fixture();
  actions.sendChatMessage = async () => { calls.push(['failed-send']); return false; };
  assert.equal(await sendNewThreadCommand('task', actions), 'send_failed');
  assert.deepEqual(calls, [['create'], ['failed-send']]);
});

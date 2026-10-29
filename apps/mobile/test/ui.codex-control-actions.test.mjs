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

test('home input opens a local draft and defers host creation to first send', async () => {
  const { actions, calls } = fixture({}, {
    activeSessionId: null, routeName: 'draft', localDraft: { id: 'draft-new', hostId: 'host-1' },
  });
  assert.equal(await sendNewThreadCommand('  new task  ', actions), 'sent');
  assert.deepEqual(calls, [['create'], ['send', null, 'new task', 'queue']]);
});

test('a stale draft, another host draft, or a new connection never receives the home prompt', async () => {
  for (const after of [
    { activeSessionId: null, routeName: 'draft', localDraft: { id: 'draft-old', hostId: 'host-1' } },
    { activeSessionId: null, routeName: 'draft', localDraft: { id: 'draft-new', hostId: 'host-2' } },
    { activeSessionId: null, routeName: 'draft', localDraft: null },
    { phase: { kind: 'ready', generation: 2, hostBootId: 'b', since: 0 } },
  ]) {
    const { actions, calls } = fixture({ localDraft: { id: 'draft-old', hostId: 'host-1' } }, after);
    assert.equal(await sendNewThreadCommand('task', actions), 'open_failed');
    assert.deepEqual(calls, [['create']]);
  }
});

test('attachments-only home prompts reach the local draft unchanged', async () => {
  const { actions } = fixture({}, {
    activeSessionId: null, routeName: 'draft', localDraft: { id: 'draft-new', hostId: 'host-1' },
  });
  const attachments = [{ localId: 'a1', kind: 'file', name: 'notes.txt', byteLength: 4, uri: 'file:///notes.txt' }];
  const sent = [];
  actions.sendChatMessage = async (...args) => { sent.push(args); return true; };
  assert.equal(await sendNewThreadCommand('', actions, attachments), 'sent');
  assert.deepEqual(sent, [['', 'queue', attachments]]);
});

test('send failure is reported without automatically creating or retrying again', async () => {
  const { actions, calls } = fixture();
  actions.sendChatMessage = async () => { calls.push(['failed-send']); return false; };
  assert.equal(await sendNewThreadCommand('task', actions), 'send_failed');
  assert.deepEqual(calls, [['create'], ['failed-send']]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppStore } from '../src/store/store.ts';
import { createFakeDeps, makeFakeSession } from '../src/store/fake-client.ts';
import { sendNewThreadCommand } from '../src/ui/codex/control-actions.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const workspace = (workspaceId) => ({ workspaceId, title: workspaceId, path: `D:/projects/${workspaceId}`, sessionCount: 0, createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z' });

test('home send creates in the current workspace with the Settings preset and never reuses an old conversation', async () => {
  const deps = createFakeDeps({
    workspaces: [workspace('alpha'), workspace('beta')], defaultWorkspaceId: 'alpha',
    sessions: [makeFakeSession({ sessionId: 'old', workspaceId: 'alpha' })],
  });
  const store = createAppStore(deps);
  try {
    await store.getState().init();
    await tick();
    await store.getState().openSession('old');
    store.getState().resetTo({ name: 'sessions' });
    store.getState().selectWorkspace('beta');
    store.getState().setCreatePreset('default');
    const result = await sendNewThreadCommand('  build the current project  ', {
      getState: () => ({ ...store.getState(), routeName: store.getState().routes.at(-1)?.name ?? 'hosts' }),
      createSession: () => store.getState().createSession(),
      sendChatMessage: (message, mode) => store.getState().sendChatMessage(message, mode),
    });
    assert.equal(result, 'sent');
    const created = deps.client.calls.filter((call) => call.method === 'createSession');
    const sent = deps.client.calls.filter((call) => call.method === 'sendMessage');
    assert.equal(created.length, 1);
    assert.deepEqual(created[0].args, { workspaceId: 'beta', agentPreset: 'default' });
    assert.equal(sent.length, 1);
    assert.notEqual(sent[0].args.sessionId, 'old');
    assert.equal(sent[0].args.sessionId, store.getState().activeSessionId);
    assert.equal(sent[0].args.text, 'build the current project');
    assert.equal(sent[0].args.mode, 'queue');
    assert.deepEqual(store.getState().workspaceFilter, ['beta']);
  } finally { store.getState().dispose(); }
});

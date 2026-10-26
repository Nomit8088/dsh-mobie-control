import test from 'node:test';
import assert from 'node:assert/strict';
import { Bridge } from '../src/bridge.ts';

function fixture({ revoked = false } = {}) {
  const calls = [];
  const bridge = new Bridge({ get: () => undefined }, { dataDir: '.tmp/unused-control-dispatch' });
  const now = Date.now();
  bridge.store = { current: {
    devices: { d1: { deviceId: 'd1' } },
    bindings: { b1: { bindingId: 'b1', deviceId: 'd1', role: 'operator', authEpoch: 1,
      certificateExpiresAt: now + 60000, ...(revoked ? { revokedAt: now } : {}) } },
  } };
  bridge.workspaces = {
    available: true, managementAvailable: true,
    create: async (args) => { calls.push(['create', args]); return { workspaceId: 'w1' }; },
    rename: async (args) => { calls.push(['rename', args]); return { workspaceId: args.workspaceId }; },
    remove: async (args) => { calls.push(['remove', args]); return { workspaceId: args.workspaceId }; },
  };
  bridge.controls = {
    available: true, settingsAvailable: true,
    catalog: async () => ({ models: [], presets: [], permissions: [], canSelectModel: false, canSelectPreset: false, canSelectPermission: false, canManageWorkspaces: false }),
    get: async ({ sessionId }) => ({ sessionId, blank: true, running: false }),
    update: async (args) => { calls.push(['update', args]); return { ...args, blank: true, running: false }; },
  };
  const connection = { bindingId: 'b1', deviceId: 'd1', authEpoch: 1, close: () => undefined };
  const rpc = (method, args) => bridge.handleRequest(connection, { t: 'req', id: 'r1', method, args });
  return { bridge, calls, rpc };
}

test('authorized workspace and settings verbs are dispatched to the validated adapter', async () => {
  const { calls, rpc } = fixture();
  assert.equal((await rpc('workspace/create', { path: '/projects/mobile' })).ok, true);
  assert.equal((await rpc('workspace/rename', { workspaceId: 'w1', title: 'Mobile' })).ok, true);
  assert.equal((await rpc('workspace/remove', { workspaceId: 'w1' })).ok, true);
  const response = await rpc('session/settings/update', { sessionId: 's1', model: { provider: 'p', model: 'm' }, permission: 'workspace-write' });
  assert.equal(response.ok, true);
  assert.deepEqual(calls.map((call) => call[0]), ['create', 'rename', 'remove', 'update']);
  assert.equal((await rpc('control/catalog', {})).value.canManageWorkspaces, true);
});

test('every new write rechecks binding revocation before any host call', async () => {
  const { calls, rpc } = fixture({ revoked: true });
  for (const [method, args] of [
    ['workspace/create', { path: '/p' }], ['workspace/rename', { workspaceId: 'w1', title: 'x' }],
    ['workspace/remove', { workspaceId: 'w1' }], ['session/settings/update', { sessionId: 's1', permission: 'danger-full-access' }],
  ]) {
    const response = await rpc(method, args);
    assert.equal(response.ok, false);
    assert.equal(response.error.code, 'auth/binding-revoked');
  }
  assert.deepEqual(calls, []);
});

test('malformed settings and injected model fields cannot reach the adapter', async () => {
  const { calls, rpc } = fixture();
  for (const args of [
    { sessionId: 's1' }, { sessionId: 's1', arbitraryCommand: 'anything' },
    { sessionId: 's1', permission: '' },
    { sessionId: 's1', model: { provider: 'p', model: 'm', sessionId: 'other' } },
    { sessionId: 's1', model: { provider: 'p', model: 'm', apiKey: 'secret' } },
  ]) assert.equal((await rpc('session/settings/update', args)).error.code, 'protocol/args-invalid');
  assert.deepEqual(calls, []);
});

test('capability advertisement omits unsupported control domains', () => {
  const { bridge } = fixture();
  bridge.workspaces = { available: true, managementAvailable: false };
  bridge.controls = { available: false, settingsAvailable: false };
  const caps = bridge.capabilities();
  assert.ok(caps.includes('workspace/list'));
  for (const name of ['control/catalog', 'session/settings/get', 'session/settings/update', 'workspace/create', 'workspace/rename', 'workspace/remove', 'command/list', 'command/execute', 'skill/list']) assert.equal(caps.includes(name), false);
});

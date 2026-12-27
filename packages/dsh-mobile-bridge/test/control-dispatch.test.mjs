import test from 'node:test';
import assert from 'node:assert/strict';
import { BridgeError } from '@dsh-mobile/protocol';
import { Bridge } from '../src/bridge.ts';
import { CommandCatalogService } from '../src/command-catalog.ts';

function fixture({ revoked = false, exclusive = false, resolveAgent } = {}) {
  const calls = [];
  const bridge = new Bridge({ get: () => undefined }, { dataDir: '.tmp/unused-control-dispatch' });
  bridge.store = { current: { version: 3 } };
  bridge.workspaces = {
    available: true, managementAvailable: true,
    captureSessionEnvironment: async () => ({ identity: 'local' }), environmentCurrent: () => true,
    create: async (args) => { calls.push(['create', args]); return { workspaceId: 'w1' }; },
    rename: async (args) => { calls.push(['rename', args]); return { workspaceId: args.workspaceId }; },
    remove: async (args) => { calls.push(['remove', args]); return { workspaceId: args.workspaceId }; },
  };
  bridge.controls = {
    available: true, settingsAvailable: true,
    catalog: async () => ({ models: [], presets: [], permissions: [], canSelectModel: false, canSelectPreset: false, canSelectPermission: false, canManageWorkspaces: false }),
    get: async ({ sessionId }) => ({ sessionId, blank: true, running: false }),
    update: async (args, authorize) => { authorize?.(); calls.push(['update', args]); return { ...args, blank: true, running: false }; },
  };
  let authorizeCurrent = !revoked;
  bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: authorizeCurrent, code: 'auth/binding-revoked' }) } };
  const connection = {
    platformPrincipal: { accountId: 'owner' }, platformAuthorization: { mode: 'exclusive' },
    bindingId: 'b1', deviceId: 'd1', authEpoch: 1, close: () => undefined,
    negotiatedCapabilities: ['control/catalog', 'session/settings/get', 'session/settings/update', 'workspace/list', 'workspace/create', 'workspace/rename', 'workspace/remove', 'command/list', 'command/execute', 'skill/list'],
    capturePublicationGuard: () => () => { if (!authorizeCurrent) throw new BridgeError('auth/binding-revoked'); },
  };
  if (exclusive) {
    const command = { name: 'compact' };
    const commands = { list: () => [command], find: (_agent, name) => name === command.name ? command : undefined,
      async execute(_agent, line) {
        calls.push(['command', line]);
        throw new Error('fixture lost command receipt');
      },
    };
    bridge.commandCatalog = new CommandCatalogService({ get: (name) => name === 'commands' ? commands : undefined }, {
      resolveAgent: async () => {
        await resolveAgent?.(() => { authorizeCurrent = false; });
        return { agent: { session: {}, status: 'idle' } };
      },
    });
    Object.assign(connection, { negotiatedCapabilities: bridge.platformCapabilities(false) });
  }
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

test('managed exclusive controls accept normal host arguments with optional operation IDs', async () => {
  const { rpc, calls } = fixture({ exclusive: true });
  const operationId = `bop_${Buffer.alloc(16, 1).toString('base64url')}`;
  const model = { provider: 'p', model: 'm', reasoningEffort: 'high' };
  assert.deepEqual((await rpc('session/settings/update', { sessionId: 's1', model, operationId })).value.model, model);
  assert.deepEqual(calls[0], ['update', { sessionId: 's1', model }]);
  const command = { sessionId: 's1', name: 'compact', requestId: 'request1', operationId };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await rpc('command/execute', command);
    assert.equal(response.error.code, 'operation/unknown');
    assert.equal(response.error.details.operationId, operationId);
  }
  assert.deepEqual(calls.slice(1), [['command', '/compact']]);
});

test('managed commands recheck authorization after awaiting the host agent and before dispatch', async () => {
  const { rpc, calls } = fixture({ exclusive: true, resolveAgent: (revoke) => revoke() });
  const response = await rpc('command/execute', { sessionId: 's1', name: 'compact', requestId: 'request1' });
  assert.equal(response.error.code, 'auth/binding-revoked');
  assert.deepEqual(calls, []);
});

test('a managed request cannot reach the host when the platform authority is unavailable', async () => {
  const { bridge, calls, rpc } = fixture();
  bridge.platformPlane = undefined;
  const response = await rpc('workspace/create', { path: '/projects/mobile' });
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'auth/role-forbidden');
  assert.deepEqual(calls, []);
});

test('every new write rechecks binding revocation before any host call', async () => {
  const { calls, rpc } = fixture({ revoked: true });
  for (const [method, args] of [
    ['workspace/create', { path: '/p' }], ['workspace/rename', { workspaceId: 'w1', title: 'x' }],
    ['workspace/remove', { workspaceId: 'w1' }], ['session/settings/update', { sessionId: 's1', permission: 'danger-full-access' }],
  ]) {
    const response = await rpc(method, args);
    assert.equal(response.ok, false);
    assert.equal(response.error.code, 'auth/role-forbidden');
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

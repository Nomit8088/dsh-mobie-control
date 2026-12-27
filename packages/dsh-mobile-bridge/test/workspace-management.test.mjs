import test from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { WorkspaceService } from '../src/workspaces.ts';

function fixture() {
  const directory = realpathSync.native(process.cwd());
  const workspaces = [{ id: 'w1', defaultEnvironmentId: 'e1', title: 'Project', sessionIds: ['s1'], createdAt: '2026-10-20', updatedAt: '2026-10-20' }];
  const calls = [];
  const registry = {
    list: () => workspaces, get: (id) => workspaces.find((w) => w.id === id), archivedSessionIds: ['archived'],
    resolveBySession: id => workspaces.find(item => item.sessionIds.includes(id)),
    environments: { get: id => ({ id, resources: [{ kind: 'dir', path: directory }] }), mainDirectory: () => directory },
  };
  const controller = {
    create: async (request) => { calls.push(['create', request]); return { workspace: { workspaceId: 'w1', path: directory, title: 'Project' }, created: false }; },
    rename: async (request) => { calls.push(['rename', request]); return { workspace: { workspaceId: request.workspaceId, path: directory, title: request.title } }; },
    delete: async (request) => { calls.push(['delete', request]); return { deleted: true }; },
  };
  return { directory, calls, registry, controller, service: new WorkspaceService(registry, controller) };
}

test('workspace management uses exact controller methods and canonical identity receipts', async () => {
  const { directory, service, calls } = fixture();
  assert.equal(service.managementAvailable, true);
  assert.deepEqual(await service.create({ path: directory }), { workspaceId: 'w1' });
  assert.deepEqual(await service.rename({ workspaceId: 'w1', title: 'Renamed' }), { workspaceId: 'w1' });
  assert.deepEqual(await service.remove({ workspaceId: 'w1' }), { workspaceId: 'w1' });
  assert.deepEqual(calls, [['create', { path: directory }], ['rename', { workspaceId: 'w1', title: 'Renamed' }], ['delete', { workspaceId: 'w1' }]]);
  assert.deepEqual(service.archivedSessionIds(), ['archived']);
  assert.equal(service.workspaceIdFor('s1'), 'w1', 'adapter does not mutate grouping or history itself');
});

test('invalid paths, ids, and bounded titles never reach the controller', async () => {
  const { service, calls } = fixture();
  for (const badPath of ['relative/path', '', '   ', '/safe\u0000bad', 'a'.repeat(4097)]) {
    await assert.rejects(() => service.create({ path: badPath }), { code: 'workspace/invalid-path' });
  }
  for (const title of ['', '   ', 'x'.repeat(257), 'line\nbreak']) {
    await assert.rejects(() => service.rename({ workspaceId: 'w1', title }), { code: 'workspace/invalid-params' });
  }
  await assert.rejects(() => service.rename({ workspaceId: 'missing', title: 'ok' }), { code: 'workspace/not-found' });
  await assert.rejects(() => service.remove({ workspaceId: 'missing' }), { code: 'workspace/not-found' });
  assert.deepEqual(calls, []);
});

test('directory adoption failures are preserved without creating directories automatically', async () => {
  const { registry, controller, directory } = fixture();
  controller.create = async () => { throw Object.assign(new Error('missing directory'), { code: 'workspace/invalid-path' }); };
  const service = new WorkspaceService(registry, controller, { ensureDefaultWorkspace: true });
  await assert.rejects(() => service.create({ path: directory }), { code: 'workspace/invalid-path' });
});

test('management capability stays false for partial controllers without breaking grouping', async () => {
  const { registry, controller } = fixture();
  delete controller.delete;
  const service = new WorkspaceService(registry, controller);
  assert.equal(service.available, true);
  assert.equal(service.managementAvailable, false);
  assert.equal(service.list([]).items.length, 1);
  await assert.rejects(() => service.remove({ workspaceId: 'w1' }), { code: 'workspace/unavailable' });
  assert.equal(new WorkspaceService(undefined, controller).managementAvailable, false);
});

test('an unconfirmed delete receipt is never presented as successful', async () => {
  const { registry, controller } = fixture();
  controller.delete = async () => ({ deleted: false });
  const service = new WorkspaceService(registry, controller);
  await assert.rejects(() => service.remove({ workspaceId: 'w1' }), { code: 'workspace/delete-failed' });
});

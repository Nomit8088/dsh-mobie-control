import test from 'node:test';
import assert from 'node:assert/strict';
import { ControlSettingsService } from '../src/control-settings.ts';
import { BridgeError } from '@dsh-mobile/protocol';

function fixture({ blank = true, running = false, missing = [] } = {}) {
  const calls = [];
  const values = {
    sessionListMetadata: { blank }, modelSelection: { next: { provider: 'p', model: 'm', reasoningEffort: 'low' } },
    agentPreset: 'coder', permissions: { currentValue: 'workspace-write' },
  };
  const agent = { session: { id: 's1' }, ctx: {}, status: running ? 'running' : 'idle', options: {} };
  const services = {
    modelController: {
      catalog: async () => ({ groups: [{ id: 'p', name: 'Provider', apiKey: 'SECRET', models: [{ id: 'm', name: 'Model', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }] }], credentials: 'SECRET' }),
    },
    agentPresets: {
      remoteExportList: async () => ({ presets: [
        { id: 'coder', name: 'Coder', description: 'Code tasks', systemPrompt: 'SECRET' },
        { id: 'broken', broken: 'private diagnostic' },
      ] }),
      select: async (target, id) => { calls.push(['preset', target, id]); values.agentPreset = id; return id; },
    },
    permissionPresets: {
      catalog: () => ({ options: [
        { value: 'workspace-write', name: 'Workspace', description: 'Confined writes' },
        { value: 'danger-full-access', name: 'Full', description: 'Host configured permissions' },
        { value: 'custom', name: 'Custom' },
        { value: 'unsafe\n/model x', name: 'Bad' },
      ], apiKey: 'SECRET' }),
      current: () => values.permissions.currentValue,
      set: () => { throw new Error('must use canonical command path'); },
    },
    commands: {
      execute: async (target, line, attachments, signal) => {
        calls.push(['permission', target, line, attachments]);
        assert.ok(signal instanceof AbortSignal);
        values.permissions.currentValue = line.slice('/permission '.length);
        return { commandId: 'c1', result: { kind: 'success' } };
      },
    },
  };
  for (const key of missing) delete services[key];
  const controller = {
    resolveAgent: async (id) => id === 's1' ? { agent } : { error: { code: 'session/not-found', message: 'secret diagnostic' } },
    projections: async () => ({ values }),
    selectModel: async (request) => { calls.push(['model', request]); values.modelSelection.next = { provider: request.provider, model: request.model, ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}) }; return { selected: values.modelSelection.next }; },
  };
  return { service: new ControlSettingsService({ get: (name) => services[name] }, controller), calls, controller, services, values, agent };
}

test('standalone model controller enables selection without other catalogs', async () => {
  const { service, calls } = fixture({ missing: ['agentPresets', 'permissionPresets'] });
  assert.equal(service.settingsAvailable, true);
  const catalog = await service.catalog();
  assert.equal(catalog.canSelectModel, true);
  assert.deepEqual(catalog.models[0].reasoningEfforts, ['low', 'high']);
  const model = { provider: 'p', model: 'm', reasoningEffort: 'high' };
  await service.update({ sessionId: 's1', model });
  assert.deepEqual(calls, [['model', { sessionId: 's1', ...model }]]);
});

test('empty or failed standalone catalog never retries the legacy source', async () => {
  const { service, services, controller } = fixture();
  let legacyCalls = 0;
  controller.modelCatalog = async () => { legacyCalls++; };
  delete services.modelController;
  assert.equal((await service.catalog()).canSelectModel, false);
  assert.equal(legacyCalls, 0);
  for (const catalog of [async () => ({ groups: [] }), async () => { throw new Error('offline'); }]) {
    services.modelController = { catalog };
    const result = await service.catalog();
    assert.deepEqual(result.models, []);
    assert.equal(result.canSelectModel, false);
    assert.equal(result.canSelectPreset, true);
    assert.equal(result.canSelectPermission, true);
  }
  assert.equal(legacyCalls, 0);
});

test('throwing optional service lookups do not break capability advertisement', async () => {
  const { controller } = fixture();
  const service = new ControlSettingsService({ get() { throw new Error('service not registered'); } }, controller);
  assert.equal(service.available, false);
  assert.equal(service.settingsAvailable, false);
  const catalog = await service.catalog();
  assert.equal(catalog.canSelectModel, false);
  assert.equal(catalog.canSelectPreset, false);
  assert.equal(catalog.canSelectPermission, false);
  const absent = new ControlSettingsService({ get() { throw new Error('missing'); } }, {});
  assert.equal(absent.available, false);
  assert.equal(absent.settingsAvailable, false);
  assert.deepEqual((await absent.catalog()).models, []);
});

test('independent catalog failures preserve the successful domains', async () => {
  for (const failing of ['models', 'presets', 'permissions']) {
    const { service, services } = fixture();
    const failure = () => { throw new Error('SECRET private diagnostic'); };
    if (failing === 'models') services.modelController.catalog = failure;
    if (failing === 'presets') services.agentPresets.remoteExportList = async () => { throw new Error('SECRET'); };
    if (failing === 'permissions') services.permissionPresets.catalog = failure;
    const catalog = await service.catalog();
    assert.equal(catalog.canSelectModel, failing !== 'models');
    assert.equal(catalog.canSelectPreset, failing !== 'presets');
    assert.equal(catalog.canSelectPermission, failing !== 'permissions');
    assert.deepEqual(catalog[failing], []);
    assert.ok(!JSON.stringify(catalog).includes('SECRET'));
  }
});

test('catalog bounds counts, metadata and actual serialized UTF-8 size', async () => {
  const { service, services } = fixture();
  const long = '长'.repeat(5000);
  services.modelController.catalog = async () => ({ groups: [{ id: 'p', models: Array.from({ length: 600 }, (_, index) => ({ id: `m${index}`, name: long, reasoning: { efforts: Array.from({ length: 100 }, (_, effort) => ({ id: `effort${effort}` })) } })) }] });
  services.agentPresets.remoteExportList = async () => ({ presets: Array.from({ length: 600 }, (_, index) => ({ id: `preset${index}`, name: long, description: long, systemPrompt: 'SECRET' })) });
  services.permissionPresets.catalog = () => ({ options: Array.from({ length: 600 }, (_, index) => ({ value: `permission${index}`, name: long, description: long })) });
  const catalog = await service.catalog();
  assert.ok(catalog.models.length > 0 && catalog.models.length <= 256);
  assert.ok(catalog.presets.length > 0 && catalog.presets.length <= 128);
  assert.ok(catalog.permissions.length > 0 && catalog.permissions.length <= 128);
  for (const item of [...catalog.models, ...catalog.presets, ...catalog.permissions]) {
    assert.ok(item.label.length <= 128);
    if (item.description) assert.ok(item.description.length <= 512);
  }
  assert.ok(catalog.models.every((model) => model.reasoningEfforts.length <= 16));
  assert.ok(Buffer.byteLength(JSON.stringify(catalog), 'utf8') < 200 * 1024);
  assert.ok(!JSON.stringify(catalog).includes('SECRET'));
});

test('session becoming busy while catalog loads is rejected before any mutation', async () => {
  const { service, agent, services, calls } = fixture();
  const original = services.modelController.catalog;
  services.modelController.catalog = async () => { const catalog = await original(); agent.status = 'running'; return catalog; };
  await assert.rejects(() => service.update({ sessionId: 's1', model: { provider: 'p', model: 'm' }, permission: 'workspace-write' }), { code: 'session/agent-busy' });
  assert.deepEqual(calls, []);
});

test('shared settings stop a queued patch and stop between mutations on revocation', async () => {
  const { service, controller, calls } = fixture();
  let current = true;
  const authorize = () => { if (!current) throw new BridgeError('session/not-found'); };
  const selectModel = controller.selectModel;
  controller.selectModel = async (request) => {
    const result = await selectModel(request);
    current = false;
    return result;
  };
  const first = service.update({ sessionId: 's1', model: { provider: 'p', model: 'm' }, permission: 'workspace-write' }, authorize);
  const second = service.update({ sessionId: 's1', preset: 'coder' }, authorize);
  await Promise.all([
    assert.rejects(first, { code: 'session/not-found' }),
    assert.rejects(second, { code: 'session/not-found' }),
  ]);
  assert.deepEqual(calls, [['model', { sessionId: 's1', provider: 'p', model: 'm' }]]);
});

test('catalog normalizes actual DSH shapes and strips secrets, broken presets and derived permission values', async () => {
  const { service } = fixture();
  const value = await service.catalog();
  assert.equal(value.canSelectModel, true);
  assert.equal(value.canSelectPreset, true);
  assert.equal(value.canSelectPermission, true);
  assert.deepEqual(value.models[0], { id: '["p","m"]', provider: 'p', model: 'm', label: 'Model', reasoningEfforts: ['low', 'high'] });
  assert.deepEqual(value.presets, [{ id: 'coder', label: 'Coder', description: 'Code tasks' }]);
  assert.deepEqual(value.permissions.map(({ id }) => id), ['workspace-write', 'danger-full-access']);
  assert.ok(!JSON.stringify(value).includes('SECRET'));
  assert.ok(!JSON.stringify(value).includes('systemPrompt'));
});

test('get resolves canonical session ownership and reads only supported projection fields', async () => {
  const { service } = fixture();
  assert.deepEqual(await service.get({ sessionId: 's1' }), { sessionId: 's1', model: { provider: 'p', model: 'm', reasoningEffort: 'low' }, preset: 'coder', permission: 'workspace-write', blank: true, running: false });
  await assert.rejects(() => service.get({ sessionId: 'foreign' }), { code: 'session/not-found' });
});

test('update uses flat model API and canonical permission command, with fresh returned settings', async () => {
  const { service, calls, agent } = fixture();
  const result = await service.update({ sessionId: 's1', model: { provider: 'p', model: 'm', reasoningEffort: 'high' }, preset: 'coder', permission: 'danger-full-access' });
  assert.deepEqual(calls, [ ['preset', agent, 'coder'], ['model', { sessionId: 's1', provider: 'p', model: 'm', reasoningEffort: 'high' }], ['permission', agent, '/permission danger-full-access', []] ]);
  assert.equal(result.model.reasoningEffort, 'high');
  assert.equal(result.permission, 'danger-full-access');
});

test('model update needs matching session projection readback, even if the host returns a selection', async () => {
  const { service, controller, values, agent } = fixture();
  const model = { provider: 'p', model: 'm', reasoningEffort: 'high' };
  controller.selectModel = async () => ({ selected: model });
  await assert.rejects(() => service.update({ sessionId: 's1', model }), { code: 'operation/unknown' });
  assert.equal((await service.get({ sessionId: 's1' })).model.reasoningEffort, 'low');
  delete values.modelSelection;
  agent.options = model;
  await assert.rejects(() => service.update({ sessionId: 's1', model }), { code: 'operation/unknown' });
});

test('model mutation strips extra wire fields and cannot overwrite canonical session identity', async () => {
  const { service, calls } = fixture();
  await service.update({ sessionId: 's1', model: { provider: 'p', model: 'm', sessionId: 'foreign', apiKey: 'SECRET' } });
  assert.deepEqual(calls, [['model', { sessionId: 's1', provider: 'p', model: 'm' }]]);
});

test('all patch fields validate before any mutation and no arbitrary command can execute', async () => {
  for (const patch of [
    { preset: 'invented' }, { permission: 'custom' }, { permission: 'workspace-write\n/model x' },
    { model: { provider: 'bad', model: 'm' } }, { model: { provider: 'p', model: 'm', reasoningEffort: 'extreme' } },
  ]) {
    const { service, calls } = fixture();
    await assert.rejects(() => service.update({ sessionId: 's1', preset: 'coder', ...patch }));
    assert.deepEqual(calls, []);
  }
});

test('running and nonblank sessions expose state but reject disallowed mutations', async () => {
  const busy = fixture({ running: true });
  assert.equal((await busy.service.get({ sessionId: 's1' })).running, true);
  for (const patch of [
    { model: { provider: 'p', model: 'm' } }, { preset: 'coder' },
    { model: { provider: 'p', model: 'm' }, permission: 'danger-full-access' },
    { preset: 'coder', permission: 'danger-full-access' },
  ]) await assert.rejects(() => busy.service.update({ sessionId: 's1', ...patch }), { code: 'session/agent-busy' });
  assert.deepEqual(busy.calls, []);
  const started = fixture({ blank: false });
  await assert.rejects(() => started.service.update({ sessionId: 's1', preset: 'coder' }), { code: 'agent-preset/locked' });
  assert.deepEqual(started.calls, []);
});

test('permission-only changes use the live canonical command without stopping a running session', async () => {
  const { service, calls, agent } = fixture({ running: true, blank: false });
  const result = await service.update({ sessionId: 's1', permission: 'danger-full-access' });
  assert.deepEqual(calls, [['permission', agent, '/permission danger-full-access', []]]);
  assert.equal(result.permission, 'danger-full-access');
  assert.equal(result.running, true);
  assert.equal(result.blank, false);
  assert.deepEqual(result.model, { provider: 'p', model: 'm', reasoningEffort: 'low' });
  assert.equal(agent.status, 'running');
});

test('permission-only changes remain valid if generation begins during catalog loading', async () => {
  const { service, agent, services, calls } = fixture();
  const original = services.modelController.catalog;
  services.modelController.catalog = async () => { const catalog = await original(); agent.status = 'running'; return catalog; };
  const result = await service.update({ sessionId: 's1', permission: 'danger-full-access' });
  assert.equal(result.running, true);
  assert.deepEqual(calls, [['permission', agent, '/permission danger-full-access', []]]);
});

test('running permission changes still validate capability, option and session identity', async () => {
  for (const [patch, missing, code] of [
    [{ sessionId: 's1', permission: 'custom' }, [], 'control/invalid-permission'],
    [{ sessionId: 's1', permission: 'danger-full-access\n/model x' }, [], 'control/invalid-params'],
    [{ sessionId: 's1', permission: 'danger-full-access' }, ['commands'], 'control/permission-unavailable'],
    [{ sessionId: 'foreign', permission: 'danger-full-access' }, [], 'session/not-found'],
  ]) {
    const { service, calls } = fixture({ running: true, missing });
    await assert.rejects(() => service.update(patch), { code });
    assert.deepEqual(calls, []);
  }
});

test('capabilities degrade independently and missing mutations fail honestly', async () => {
  const { service, controller } = fixture({ missing: ['commands', 'agentPresets'] });
  const catalog = await service.catalog();
  assert.equal(catalog.canSelectModel, true);
  assert.equal(catalog.canSelectPreset, false);
  assert.equal(catalog.canSelectPermission, false);
  await assert.rejects(() => service.update({ sessionId: 's1', permission: 'workspace-write' }), { code: 'control/permission-unavailable' });
  delete controller.resolveAgent;
  assert.equal(service.settingsAvailable, false);
  assert.equal((await service.catalog()).canSelectModel, false);
  const absent = new ControlSettingsService({ get: () => undefined }, {});
  assert.equal(absent.available, false);
  assert.equal(absent.settingsAvailable, false);
});

test('missing blank projection cannot pretend the session is safe to recompose', async () => {
  const { service, values, calls } = fixture();
  delete values.sessionListMetadata;
  await assert.rejects(() => service.update({ sessionId: 's1', preset: 'coder' }), { code: 'control/unavailable' });
  assert.deepEqual(calls, []);
});

test('unavailable or failed permission commands never report a successful mutation', async () => {
  for (const result of [undefined, { result: { kind: 'error', text: 'private error' } }]) {
    const { service, services } = fixture();
    services.commands.execute = async () => result;
    await assert.rejects(() => service.update({ sessionId: 's1', permission: 'danger-full-access' }), { code: 'control/permission-unavailable' });
  }
});

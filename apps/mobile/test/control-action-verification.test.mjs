import test from 'node:test';
import assert from 'node:assert/strict';
import { createControlService } from '../src/device/control-service.ts';
import { validateDeviceControlValue } from '@dsh-mobile/protocol';

const owner = { ownerId: 'owner:verify', originInputId: 'input:verify', ownerEpoch: 1, hostBootId: 'boot', sessionId: 'session', agentId: 'agent' };
const app = { resourceId: 'app:maps', kind: 'app', displayName: 'Maps', packageName: 'example.maps', userId: 'serial:0', systemActions: ['observe', 'act'] };
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

async function harness(action) {
  const memory = new Map(), calls = [], contexts = new Map();
  let serial = 0, clock = 1000;
  const observation = (name, extra = {}) => ({
    observationId: name, packageName: app.packageName, userId: app.userId, windowId: 7, rotation: 0,
    capturedAt: new Date(clock).toISOString(), expiresAt: new Date(clock + 3000).toISOString(),
    nodes: [{ nodeId: 'node:input', text: 'verified private text' }], ...extra,
  });
  const native = {
    installContext: async value => { contexts.set(value.taskId, value); },
    invalidateTask: async taskId => { contexts.delete(taskId); },
    revokeTask: async taskId => { contexts.delete(taskId); },
    checkContext: async value => {
      if (contexts.get(value.taskId)?.generation !== value.generation) throw Error('native context expired');
    },
    execute: async input => {
      calls.push(input);
      if (input.operation === 'ui.observe') return { effect: 'executed', verification: 'not_checked', result: observation('obs:' + calls.length) };
      return action ? action(input, observation) : { effect: 'executed', verification: 'passed', result: {
        dispatched: true, observeRequired: true,
        verificationDetails: { kind: 'text_readback', reason: 'text_matches', waitedMs: 200, stable: true },
        observation: observation('after:' + calls.length),
      } };
    },
  };
  const service = await createControlService({
    storage: { get: async key => memory.get(key) ?? null, set: async (key, value) => { memory.set(key, value); }, delete: async key => { memory.delete(key); }, keys: async () => [...memory.keys()] },
    native, id: () => String(++serial), now: () => clock, taskTtlMs: 60000, leaseTtlMs: 30000,
  });
  const caller = await service.connectSource({ sourceId: 'local:assistant', kind: 'local' });
  await service.registerResource(app);
  await service.grant({ sourceId: 'local:assistant', resourceId: app.resourceId, actions: ['observe', 'act'] });
  const task = await service.open(caller, { deviceId: 'phone', owner });
  const execute = async (operationId, operation, input) => service.execute(caller, { taskId: task.taskId, taskGeneration: task.generation, operationId, operation, input });
  const get = operationId => service.operationGet(caller, task.taskId, operationId);
  const observe = async () => {
    const operationId = 'observe:' + calls.length;
    await execute(operationId, 'ui.observe', { resourceId: app.resourceId });
    await service.waitForIdle();
    return (await get(operationId)).result;
  };
  return { service, caller, task, memory, calls, native, observation, execute, get, observe, advance: ms => { clock += ms; } };
}

test('verified action returns a usable fresh observation and retires the old one without replay', async t => {
  const h = await harness();
  t.after(() => h.service.dispose());
  const upload = await h.service.artifactBegin(h.caller, { taskId: h.task.taskId, mediaType: 'text/plain', totalBytes: 1, sha256: 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb' });
  await h.service.artifactChunk(h.caller, { taskId: h.task.taskId, uploadId: upload.uploadId, offset: 0, data: 'YQ==' });
  await h.service.artifactSeal(h.caller, { taskId: h.task.taskId, uploadId: upload.uploadId });
  const before = await h.observe();
  const args = { observationId: before.observationId, nodeId: 'node:input', text: 'hello' };
  await h.execute('input', 'ui.setText', args);
  await h.service.waitForIdle();
  const value = await h.get('input');
  assert.equal(value.effect, 'executed');
  assert.equal(value.verification, 'passed');
  assert.equal(value.result.observeRequired, false);
  assert.equal(value.result.observation.observationId, 'after:2');
  const wire = await h.service.rpc(h.caller, 'device/control/operation/get', { taskId: h.task.taskId, operationId: 'input' });
  validateDeviceControlValue('device/control/operation/get', wire);
  assert.equal(wire.result.observation.observationId, 'after:2');
  await h.execute('input', 'ui.setText', args);
  assert.equal(h.calls.length, 2, 'same operationId reconciles, never redispatches');
  await assert.rejects(h.execute('old', 'ui.tap', { observationId: before.observationId, nodeId: 'node:input' }), { code: 'device/stale-observation' });
  await h.execute('next', 'ui.tap', { observationId: value.result.observation.observationId, nodeId: 'node:input' });
  await h.service.waitForIdle();
  assert.equal(h.calls.length, 3);
  const preserved = await h.service.readArtifact(h.caller, { taskId: h.task.taskId, artifactId: upload.uploadId });
  assert.equal(preserved.data, 'YQ==', 'retiring observations leaves independent file upload artifacts intact');
  assert.ok(![...h.memory.values()].join('').includes('verified private text'), 'observed content never enters the durable ledger');
});

test('UI verification excludes another UI step while duplicate operation IDs remain reconcilable', async t => {
  const entered = deferred(), work = deferred();
  const h = await harness(async () => { entered.resolve(); return work.promise; });
  t.after(() => h.service.dispose());
  const before = await h.observe();
  const args = { observationId: before.observationId, nodeId: 'node:input' };
  await h.execute('tap', 'ui.tap', args);
  await entered.promise;
  await assert.rejects(h.execute('concurrent', 'ui.observe', { resourceId: app.resourceId }), { code: 'device/control-busy' });
  assert.equal((await h.execute('tap', 'ui.tap', args)).phase, 'dispatched');
  assert.equal(h.calls.length, 2);
  work.resolve({ effect: 'executed', verification: 'not_checked', result: { dispatched: true, observeRequired: true } });
  await h.service.waitForIdle();
  await assert.rejects(h.execute('old', 'ui.tap', args), { code: 'device/stale-observation' });
  assert.ok((await h.observe()).observationId);
});

test('timeout or legacy native result leaves execution unverified and requires a new observation', async t => {
  const h = await harness(async () => ({ effect: 'executed', verification: 'not_checked', result: {
    dispatched: true, observeRequired: true, verificationDetails: { kind: 'ui_settled', reason: 'timeout', waitedMs: 1500, stable: false },
  } }));
  t.after(() => h.service.dispose());
  const before = await h.observe();
  await h.execute('tap', 'ui.tap', { observationId: before.observationId, nodeId: 'node:input' });
  await h.service.waitForIdle();
  const result = await h.get('tap');
  assert.equal(result.effect, 'executed');
  assert.equal(result.verification, 'not_checked');
  assert.equal(result.result.observation, undefined);
  assert.equal(result.result.observeRequired, true);
  await assert.rejects(h.execute('stale', 'ui.tap', { observationId: before.observationId, nodeId: 'node:input' }), { code: 'device/stale-observation' });
  assert.equal(h.calls.length, 2);
});

test('failed text verification preserves the dispatched effect and never repeats it', async t => {
  const h = await harness(async (_input, observation) => ({ effect: 'executed', verification: 'failed', result: {
    dispatched: true, observeRequired: true, verificationDetails: { kind: 'text_readback', reason: 'text_mismatch', waitedMs: 200, stable: true }, observation: observation('obs:mismatch'),
  } }));
  t.after(() => h.service.dispose());
  const before = await h.observe();
  const args = { observationId: before.observationId, nodeId: 'node:input', text: 'expected' };
  await h.execute('input', 'ui.setText', args);
  await h.service.waitForIdle();
  const result = await h.get('input');
  assert.equal(result.effect, 'executed');
  assert.equal(result.verification, 'failed');
  assert.equal(result.result.observation.observationId, 'obs:mismatch');
  await h.execute('input', 'ui.setText', args);
  assert.equal(h.calls.length, 2);
});

test('foreign, expired or oversized post-action observations cannot grant usable references', async t => {
  for (const [name, extra] of [
    ['package', { packageName: 'foreign.app' }], ['profile', { userId: 'serial:9' }],
    ['expired', { expiresAt: new Date(999).toISOString() }], ['image', { image: { artifactId: 'foreign' } }],
    ['nodes', { nodes: Array.from({ length: 201 }, (_, index) => ({ nodeId: 'node:' + index })) }],
    ['utf8-budget', { nodes: Array.from({ length: 30 }, (_, index) => ({ nodeId: 'node:' + index, text: '字'.repeat(1024) })) }],
  ]) await t.test(name, async t => {
    const h = await harness(async (_input, observation) => ({ effect: 'executed', verification: 'passed', result: { observation: observation('obs:bad', extra) } }));
    t.after(() => h.service.dispose());
    await h.execute('open', 'ui.openApp', { resourceId: app.resourceId });
    await h.service.waitForIdle();
    assert.equal((await h.get('open')).contentAvailable, false);
    await assert.rejects(h.execute('bad', 'ui.tap', { observationId: 'obs:bad', nodeId: 'node:input' }), { code: 'device/stale-observation' });
    assert.equal(h.calls.length, 1);
  });
});

test('post-action observation expires at the native deadline, not the longer JS cache lifetime', async t => {
  const h = await harness();
  t.after(() => h.service.dispose());
  await h.execute('open', 'ui.openApp', { resourceId: app.resourceId });
  await h.service.waitForIdle();
  h.advance(3001);
  await assert.rejects(h.execute('expired', 'ui.tap', { observationId: 'after:1', nodeId: 'node:input' }), { code: 'device/stale-observation' });
  assert.equal(h.calls.length, 1);
});

for (const replacement of ['ui.openApp', 'ui.observe']) {
  test(`screenshot retired by ${replacement} cannot escape an awaiting native release gate`, async t => {
    const h = await harness();
    t.after(() => h.service.dispose());
    const image = { artifactId: 'image:old', width: 1, height: 1, bytes: 1, mediaType: 'image/jpeg', sha256: 'a'.repeat(64), imageToScreen: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 } };
    const execute = h.native.execute;
    let images = true;
    h.native.execute = async input => {
      const value = await execute(input);
      if (images && input.operation === 'ui.observe') value.result.image = image;
      return value;
    };
    h.native.readArtifact = async (_context, artifactId, offset) => ({ artifactId, offset, data: 'YQ==', bytes: 1, totalBytes: 1, length: 1, sha256: image.sha256, eof: true });
    await h.observe();
    const entered = deferred(), gate = deferred(), check = h.native.checkContext;
    let checks = 0;
    h.native.checkContext = async context => {
      await check(context);
      if (++checks === 3) { entered.resolve(); await gate.promise; }
    };
    const reading = h.service.readArtifact(h.caller, { taskId: h.task.taskId, artifactId: image.artifactId });
    const rejected = assert.rejects(reading, { code: 'device/permission-expired' });
    await entered.promise;
    images = false;
    await h.execute('replacement', replacement, { resourceId: app.resourceId });
    await h.service.waitForIdle();
    gate.resolve();
    await rejected;
    await assert.rejects(h.service.readArtifact(h.caller, { taskId: h.task.taskId, artifactId: image.artifactId }), { code: 'device/permission-expired' });
  });
}

test('stop during verification drops the late observation and retains metadata only', async t => {
  const entered = deferred(), work = deferred();
  const h = await harness(async () => { entered.resolve(); return work.promise; });
  t.after(() => h.service.dispose());
  await h.execute('open', 'ui.openApp', { resourceId: app.resourceId });
  await entered.promise;
  await h.service.stopTask(h.task.taskId);
  work.resolve({ effect: 'executed', verification: 'passed', result: { observation: h.observation('obs:late') } });
  await h.service.waitForIdle();
  const ledger = await h.get('open');
  assert.equal(ledger.contentAvailable, false);
  assert.equal(ledger.result, undefined);
  assert.ok(!JSON.stringify(ledger).includes('obs:late'));
  assert.equal(h.calls.length, 1);
});

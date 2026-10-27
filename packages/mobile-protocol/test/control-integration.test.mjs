import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createControlService } from '../../../apps/mobile/src/device/control-service.ts';
import { projectControlEvent } from '../../../apps/mobile/src/device/control-wire.ts';
import { CAP_DEVICE_CONTROL_V2 } from '../src/constants.ts';
import { makeDeviceControlRequest, parseDeviceControlRequest, validateDeviceControlValue, parseDeviceControlEvent, DEVICE_CONTROL_METHODS } from '../src/device-control.ts';

const caps = [CAP_DEVICE_CONTROL_V2];
const owner = { ownerId: 'owner:integration', originInputId: 'input:integration', ownerEpoch: 0, hostBootId: 'boot:integration', sessionId: 'session:integration', agentId: 'agent:integration' };
async function setup(t) {
  const values = new Map(); let serial = 0;
  const frames = [];
  const native = { installContext: async () => {}, revokeTask: async () => {}, invalidateTask: async () => {}, checkContext: async () => {}, execute: async () => ({ effect: 'executed', verification: 'passed', result: { text: 'abc' } }) };
  const service = await createControlService({
    id: () => String(++serial),
    storage: { get: async (key) => values.get(key) ?? null, set: async (key, value) => { values.set(key, value); }, delete: async (key) => { values.delete(key); }, keys: async () => [...values.keys()] },
    native,
    onEvent: (event) => { const frame = projectControlEvent(event); if (frame) frames.push(frame); },
  });
  t.after(() => service.dispose());
  const caller = await service.connectSource({ sourceId: 'host:integration', kind: 'host', connectionId: 'connection:1', authLeaseExpiresAt: Date.now() + 600000 });
  let requestId = 0;
  const covered = new Set();
  const rpc = async (method, args, asCaller = caller) => {
    const frame = makeDeviceControlRequest('rpc:' + ++requestId, method, args, caps);
    const parsed = parseDeviceControlRequest(JSON.parse(JSON.stringify(frame)), caps);
    const raw = await service.rpc(asCaller, parsed.method, parsed.args);
    const value = validateDeviceControlValue(method, JSON.parse(JSON.stringify(raw)));
    covered.add(method);
    return value;
  };
  return { service, caller, rpc, frames, covered, native };
}

test('real phone authority and wire validators interoperate across all twelve RPC methods', async (t) => {
  const h = await setup(t);
  await h.service.registerResource({ resourceId: 'file:integration', kind: 'file', displayName: 'file.txt', locator: { uri: 'content://test/file' }, systemActions: ['read', 'modify'] });
  await h.service.grant({ sourceId: 'host:integration', resourceId: 'file:integration', actions: ['read', 'modify'] });
  await h.service.connectSource({ sourceId: 'host:other', kind: 'host', connectionId: 'connection:other', authLeaseExpiresAt: Date.now() + 600000 });
  await h.service.registerResource({ resourceId: 'file:other-source', kind: 'file', displayName: 'other-secret.txt', locator: { uri: 'content://test/other-secret' }, systemActions: ['read'] });
  await h.service.grant({ sourceId: 'host:other', resourceId: 'file:other-source', actions: ['read'] });
  const task = await h.rpc('device/control/open', { deviceId: 'device:integration', owner });
  assert.deepEqual(task.resources.map((r) => r.resourceId), ['file:integration']);
  assert.deepEqual(task.requests, []);
  assert.equal(JSON.stringify(task).includes('other-secret'), false);
  assert.equal(JSON.stringify(task).includes('content://'), false);
  const context = { taskId: task.taskId, taskGeneration: task.generation };
  assert.match(task.deadlineAt, /^\d{4}-/);
  const started = await h.rpc('device/control/execute', { ...context, operationId: 'op:integration', operation: 'file.read', input: { resourceId: 'file:integration', offset: 0, maxBytes: 3 } });
  assert.equal(started.accepted, true);
  await h.service.waitForIdle();
  const result = await h.rpc('device/control/operation/get', { taskId: task.taskId, operationId: 'op:integration' });
  assert.equal(result.effect, 'executed');
  assert.deepEqual(result.result, { text: 'abc' });

  const bytes = Buffer.from('abc'); const sha256 = createHash('sha256').update(bytes).digest('hex');
  const upload = await h.rpc('device/control/artifact/begin', { ...context, mediaType: 'text/plain', bytes: bytes.length, sha256 });
  assert.equal(upload.chunkBytes, 65536);
  const chunkArgs = { ...context, uploadId: upload.uploadId, offset: 0, data: bytes.toString('base64') };
  const chunk = await h.rpc('device/control/artifact/chunk', chunkArgs);
  assert.equal(chunk.received, bytes.length);
  assert.deepEqual(await h.rpc('device/control/artifact/chunk', chunkArgs), chunk);
  const sealed = await h.rpc('device/control/artifact/seal', { ...context, uploadId: upload.uploadId });
  const read = await h.rpc('device/control/artifact/read', { ...context, artifactId: sealed.artifactId, offset: 0, maxBytes: 3 });
  assert.equal(read.data, bytes.toString('base64')); assert.equal(read.sha256, sha256);

  const pending = await h.rpc('device/control/permission/request', { ...context, requestKey: 'request:integration', target: { kind: 'intent', intent: { kind: 'file', selection: 'existing', displayNameHint: 'chosen.txt' } }, actions: ['read'] });
  assert.equal(pending.state, 'pending'); assert.equal(pending.target.kind, 'intent');
  await h.service.selectRequest(pending.requestId, { resourceId: 'file:chosen', kind: 'file', displayName: 'chosen.txt', locator: { uri: 'content://test/chosen' }, systemActions: ['read'] });
  const request = (await h.service.snapshot()).requests.find((r) => r.requestId === pending.requestId);
  await h.service.decideRequest({ requestId: pending.requestId, selectionRevision: request.selectionRevision, decision: 'approved' });
  const waiting = await h.rpc('device/control/status', { taskId: task.taskId, owner });
  assert.equal(waiting.state, 'waiting_continuation'); assert.ok(waiting.continuation);
  assert.equal(waiting.resources.some((r) => r.resourceId === 'file:chosen'), true);
  assert.equal(waiting.resources.some((r) => r.resourceId === 'file:other-source'), false);
  assert.equal(waiting.requests.some((r) => r.requestId === pending.requestId && r.resolvedResourceId === 'file:chosen' && r.state === 'approved'), true);
  const continued = await h.rpc('device/control/continue', { taskId: task.taskId, owner, expectedGeneration: waiting.continuation.expectedGeneration, continuationId: waiting.continuation.continuationId, decisionId: waiting.continuation.decisionId });
  assert.equal(continued.generation, task.generation + 1);
  const duplicate = await h.rpc('device/control/continue', { taskId: task.taskId, owner, expectedGeneration: waiting.continuation.expectedGeneration, continuationId: waiting.continuation.continuationId, decisionId: waiting.continuation.decisionId });
  assert.equal(duplicate.duplicate, true);
  const cancelled = await h.rpc('device/control/cancel', { taskId: task.taskId, operationId: 'op:integration' });
  assert.equal(cancelled.operationId, 'op:integration');
  const closed = await h.rpc('device/control/close', { taskId: task.taskId, reason: 'completed' });
  assert.equal(closed.state, 'succeeded');
  assert.deepEqual([...h.covered].sort(), [...DEVICE_CONTROL_METHODS].sort());
  assert.ok(h.frames.some((frame) => frame.event.type === 'permission' && frame.event.continuation));
  for (const frame of h.frames) assert.deepEqual(parseDeviceControlEvent(JSON.parse(JSON.stringify(frame)), caps), frame);
});

test('same-source reconnect only receives nested content-free terminal operation summaries', async (t) => {
  const h = await setup(t);
  await h.service.registerResource({ resourceId: 'file:integration', kind: 'file', displayName: 'file.txt', locator: { uri: 'content://test/file' }, systemActions: ['read'] });
  await h.service.grant({ sourceId: 'host:integration', resourceId: 'file:integration', actions: ['read'] });
  const task = await h.rpc('device/control/open', { deviceId: 'device:integration', owner });
  await h.rpc('device/control/execute', { taskId: task.taskId, taskGeneration: task.generation, operationId: 'op:integration', operation: 'file.read', input: { resourceId: 'file:integration' } });
  await h.service.waitForIdle();
  await h.service.disconnect(h.caller);
  const next = await h.service.connectSource({ sourceId: 'host:integration', kind: 'host', connectionId: 'connection:2', authLeaseExpiresAt: Date.now() + 600000 });
  const ledger = await h.rpc('device/control/operation/get', { taskId: task.taskId, operationId: 'op:integration' }, next);
  assert.equal(ledger.contentAvailable, false); assert.equal(ledger.taskState, 'failed'); assert.equal(ledger.operation.effect, 'executed');
  assert.equal(ledger.operation.operationId, 'op:integration');
  assert.equal(JSON.stringify(ledger).includes('abc'), false); assert.equal(Object.hasOwn(ledger, 'continuation'), false);
  const status = await h.rpc('device/control/status', { taskId: task.taskId }, next);
  assert.equal(status.contentAvailable, false); assert.equal(status.taskState, 'failed');
  assert.equal(Object.hasOwn(status, 'resources'), false); assert.equal(Object.hasOwn(status, 'requests'), false);
});

for (const action of ['resource_revoke', 'source_revoke', 'stop', 'pause']) test('content release rechecks synchronous ' + action + ' during awaited native gate', async (t) => {
  const h = await setup(t);
  await h.service.registerResource({ resourceId: 'file:race', kind: 'file', displayName: 'race.txt', locator: { uri: 'content://test/race' }, systemActions: ['read'] });
  await h.service.grant({ sourceId: 'host:integration', resourceId: 'file:race', actions: ['read'] });
  const task = await h.rpc('device/control/open', { deviceId: 'device:integration', owner });
  await h.rpc('device/control/execute', { taskId: task.taskId, taskGeneration: task.generation, operationId: 'op:race', operation: 'file.read', input: { resourceId: 'file:race' } });
  await h.service.waitForIdle();
  let entered, release;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  h.native.checkContext = async () => { entered(); await gate; };
  const read = h.rpc('device/control/operation/get', { taskId: task.taskId, operationId: 'op:race' });
  await started;
  const mutation = action === 'resource_revoke' ? h.service.revoke({ sourceId: 'host:integration', resourceId: 'file:race' })
    : action === 'source_revoke' ? h.service.setSourceEnabled('host:integration', false)
    : action === 'stop' ? h.service.stopTask(task.taskId) : h.service.updateSettings({ paused: true });
  release();
  await assert.rejects(read, (error) => ['device/permission-revoked', 'device/permission-expired', 'device/continuation-invalid'].includes(error.code));
  await mutation;
});

test('same owner with a different origin conflicts and another source cannot borrow task or temporary resources', async (t) => {
  const h = await setup(t);
  const task = await h.rpc('device/control/open', { deviceId: 'device:integration', owner });
  await assert.rejects(h.rpc('device/control/open', { deviceId: 'device:integration', owner: { ...owner, originInputId: 'input:other' } }), { code: 'device/conflict' });
  const other = await h.service.connectSource({ sourceId: 'host:other', kind: 'host', connectionId: 'connection:other', authLeaseExpiresAt: Date.now() + 600000 });
  await assert.rejects(h.rpc('device/control/status', { taskId: task.taskId }, other), { code: 'device/identity-invalid' });
  await assert.rejects(h.rpc('device/control/execute', { taskId: task.taskId, taskGeneration: task.generation, operationId: 'op:stolen-task', operation: 'file.read', input: { resourceId: 'file:guessed' } }, other), { code: 'device/identity-invalid' });
  const pending = await h.rpc('device/control/permission/request', { taskId: task.taskId, taskGeneration: task.generation, requestKey: 'request:temporary', target: { kind: 'intent', intent: { kind: 'file', selection: 'existing', displayNameHint: 'temporary.txt' } }, actions: ['read'] });
  await h.service.selectRequest(pending.requestId, { resourceId: 'file:temporary', kind: 'file', displayName: 'temporary.txt', locator: { uri: 'content://test/temporary' }, systemActions: ['read'] });
  const request = (await h.service.snapshot()).requests.find((r) => r.requestId === pending.requestId);
  await h.service.decideRequest({ requestId: pending.requestId, selectionRevision: request.selectionRevision, decision: 'approved' });
  const waiting = await h.rpc('device/control/status', { taskId: task.taskId, owner });
  await assert.rejects(h.rpc('device/control/continue', { taskId: task.taskId, owner: { ...owner, originInputId: 'input:other' }, expectedGeneration: waiting.continuation.expectedGeneration, continuationId: waiting.continuation.continuationId, decisionId: waiting.continuation.decisionId }), { code: 'device/continuation-invalid' });
  const otherTask = await h.rpc('device/control/open', { deviceId: 'device:integration', owner: { ...owner, ownerId: 'owner:other', originInputId: 'input:other' } }, other);
  assert.equal(otherTask.resources.some((r) => r.resourceId === 'file:temporary'), false);
  const missing = await h.rpc('device/control/execute', { taskId: otherTask.taskId, taskGeneration: otherTask.generation, operationId: 'op:guessed-resource', operation: 'file.read', input: { resourceId: 'file:temporary' } }, other);
  assert.equal(missing.phase, 'waiting'); assert.equal(missing.effect, 'not_started');
  await h.service.waitForIdle();
  assert.equal((await h.rpc('device/control/operation/get', { taskId: otherTask.taskId, operationId: 'op:guessed-resource' }, other)).result, undefined);
});

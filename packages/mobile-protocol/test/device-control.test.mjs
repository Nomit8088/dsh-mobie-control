import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAP_DEVICE_CONTROL_V2, CAP_DEVICE, BRIDGE_CAPABILITIES, DEVICE_CONTROL_LIMITS, MAX_INBOUND_FRAME_BYTES,
} from '../src/constants.ts';
import {
  DEVICE_CONTROL_METHODS, DEVICE_CONTROL_TASK_STATES,
  validateDeviceControlArgs, validateDeviceControlValue, validateDeviceControlOperation,
  validateDeviceControlOwner, validateDeviceControlResourceIntent, validateDeviceControlContinuation,
  validateDeviceControlTask, validateDeviceControlPermission, validateDeviceControlOperationValue,
  validateDeviceControlLedger, validateDeviceControlImage, validateDeviceControlArtifactRead,
  parseDeviceControlRequest, makeDeviceControlRequest, parseDeviceControlEvent, makeDeviceControlEvent,
  negotiateDeviceControlCapabilities, negotiateDeviceControlLimits, decodeDeviceControlChunk,
  assertDeviceControlFrameBudget, projectDeviceControlTask,
} from '../src/device-control.ts';
import { encodeFrame, parseInboundFrame, makeChallenge } from '../src/frames.ts';
import { ERROR_DEFINITIONS, FATAL_CODES } from '../src/errors.ts';

const caps = [CAP_DEVICE_CONTROL_V2];
const owner = { ownerId: 'owner:1', originInputId: 'input:1', ownerEpoch: 0, hostBootId: 'boot:1', sessionId: 'session:1', agentId: 'agent:1' };
const context = { taskId: 'task:1', taskGeneration: 0 };
const time = '2026-10-27T17:00:00+08:00';
const task = { taskId: context.taskId, generation: 0, state: 'ready', deadlineAt: time };
const receipt = { continuationId: 'receipt:1', taskId: context.taskId, ownerId: owner.ownerId, decisionId: 'decision:1', expectedGeneration: 0, ownerEpoch: 0, expiresAt: time };
const summary = { operationId: 'op:1', phase: 'settled', effect: 'executed', verification: 'not_checked' };
const operation = { ...summary, taskId: context.taskId, accepted: true };
const ledger = { taskId: context.taskId, taskState: 'failed', taskReason: 'connection_lost', contentAvailable: false, operation: { ...summary, effect: 'unknown' } };
const permission = { taskId: context.taskId, requestId: 'request:1', state: 'pending', target: { kind: 'intent', intentId: 'intent:1' }, actions: ['read'], lifetime: 'task', deadlineAt: time, waitingKind: 'system_permission' };
const digest = 'a'.repeat(64);
const requestExamples = {
  'device/control/open': { deviceId: 'device:1', owner, description: '读取账单' },
  'device/control/status': { taskId: context.taskId, owner },
  'device/control/permission/request': { ...context, requestKey: 'request:1', target: { kind: 'intent', intent: { kind: 'file', selection: 'existing', displayNameHint: '账单.csv', locationHint: 'Documents/账单.csv', mimeTypes: ['text/csv'] } }, actions: ['read'], purpose: '汇总' },
  'device/control/continue': { taskId: context.taskId, owner, expectedGeneration: 0, continuationId: receipt.continuationId, decisionId: receipt.decisionId },
  'device/control/execute': { ...context, operationId: 'op:1', operation: 'ui.tap', input: { observationId: 'obs:1', nodeId: 'node:1' } },
  'device/control/operation/get': { taskId: context.taskId, operationId: 'op:1' },
  'device/control/cancel': { taskId: context.taskId, operationId: 'op:1', reason: 'user_stop' },
  'device/control/close': { taskId: context.taskId, reason: 'succeeded' },
  'device/control/artifact/read': { ...context, artifactId: 'image:1', offset: 0, maxBytes: 65536 },
  'device/control/artifact/begin': { ...context, mediaType: 'text/plain', bytes: 3, sha256: digest },
  'device/control/artifact/chunk': { ...context, uploadId: 'upload:1', offset: 0, data: 'YWJj' },
  'device/control/artifact/seal': { ...context, uploadId: 'upload:1' },
};
const responseExamples = {
  'device/control/open': task,
  'device/control/status': task,
  'device/control/permission/request': permission,
  'device/control/continue': { ...task, generation: 1, duplicate: true },
  'device/control/execute': operation,
  'device/control/operation/get': ledger,
  'device/control/cancel': { ...task, state: 'cancelled' },
  'device/control/close': { ...task, state: 'succeeded' },
  'device/control/artifact/read': { artifactId: 'image:1', offset: 0, data: 'YWJj', length: 3, bytes: 3, sha256: digest, eof: true },
  'device/control/artifact/begin': { uploadId: 'upload:1', chunkBytes: 65536, expiresAt: time },
  'device/control/artifact/chunk': { uploadId: 'upload:1', received: 3 },
  'device/control/artifact/seal': { artifactId: 'file:1', mediaType: 'text/plain', bytes: 3, sha256: digest, expiresAt: time },
};
const rejects = (fn, code = 'protocol/args-invalid') => assert.throws(fn, (error) => error.code === code);
const copy = (value) => structuredClone(value);

test('every v2 reverse RPC round-trips its actual wire args and validates its value', () => {
  assert.deepEqual(Object.keys(requestExamples), [...DEVICE_CONTROL_METHODS]);
  assert.deepEqual(Object.keys(responseExamples), [...DEVICE_CONTROL_METHODS]);
  for (const method of DEVICE_CONTROL_METHODS) {
    const frame = makeDeviceControlRequest('rpc:12', method, requestExamples[method], caps);
    assert.deepEqual(parseDeviceControlRequest(JSON.parse(encodeFrame(frame)), caps), frame, method);
    assert.deepEqual(parseInboundFrame(encodeFrame(frame)), frame, method);
    assert.deepEqual(validateDeviceControlValue(method, copy(responseExamples[method])), responseExamples[method], method);
    rejects(() => validateDeviceControlArgs(method, { ...requestExamples[method], sourceId: 'attacker' }));
    rejects(() => validateDeviceControlValue(method, { ...responseExamples[method], lease: 'forged' }));
  }
  assert.deepEqual(parseInboundFrame(JSON.stringify({ t: 'res', id: 'rpc:12', ok: true, value: task })).value, task);
});

test('v2 requires both peers to opt in; legacy capability never implies support', () => {
  assert.deepEqual(negotiateDeviceControlCapabilities(caps, caps), caps);
  assert.deepEqual(negotiateDeviceControlCapabilities([CAP_DEVICE], caps), []);
  assert.deepEqual(negotiateDeviceControlCapabilities(caps, [CAP_DEVICE]), []);
  assert.equal(BRIDGE_CAPABILITIES.includes(CAP_DEVICE_CONTROL_V2), false);
  rejects(() => parseDeviceControlRequest({ t: 'req', id: 'rpc:1', method: 'device/control/open', args: requestExamples['device/control/open'] }, [CAP_DEVICE]), 'protocol/unsupported-capability');
  const oldChallenge = makeChallenge({ hostId: 'h', hostName: 'name', hostBootId: 'boot', nonce: 'nonce', issuedAt: 1, expiresAt: 2, transport: { kind: 'lan' }, hostProof: { alg: 'Ed25519', sig: 'sig' } });
  assert.equal(Object.hasOwn(oldChallenge, 'caps'), false);
  assert.deepEqual(makeChallenge({ ...oldChallenge, caps }).caps, caps);
});

test('owner and generation fields reject missing, forged, oversized and unsafe identities', () => {
  for (const field of Object.keys(owner)) {
    const input = copy(owner); delete input[field]; rejects(() => validateDeviceControlOwner(input));
  }
  for (const value of ['', ' ', 'x'.repeat(129), 'bad\u0000id', null]) rejects(() => validateDeviceControlOwner({ ...owner, agentId: value }));
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, '1']) rejects(() => validateDeviceControlOwner({ ...owner, ownerEpoch: value }));
  for (const field of ['sourceId', 'policyEpoch', 'connectionGeneration', 'fence', 'lease']) rejects(() => validateDeviceControlOwner({ ...owner, [field]: 'forged' }));
  rejects(() => validateDeviceControlArgs('device/control/execute', { ...requestExamples['device/control/execute'], taskGeneration: -1 }));
});

test('resource intents remain hints and cannot carry access paths or unrelated authorities', () => {
  const input = requestExamples['device/control/permission/request'];
  for (const field of ['uri', 'resourceId', 'path', 'sourceId', 'intentId']) {
    const changed = copy(input); changed.target.intent[field] = '/private'; rejects(() => validateDeviceControlArgs('device/control/permission/request', changed));
  }
  const both = { ...input, target: { ...input.target, resourceId: 'file:1' } };
  rejects(() => validateDeviceControlArgs('device/control/permission/request', both));
  for (const actions of [[], ['read', 'read'], ['unknown'], ['observe'], ['act']]) rejects(() => validateDeviceControlArgs('device/control/permission/request', { ...input, actions }));
  rejects(() => validateDeviceControlResourceIntent({ kind: 'app', selection: 'create' }));
  rejects(() => validateDeviceControlResourceIntent({ kind: 'file', selection: 'existing', displayNameHint: 'x'.repeat(1025) }));
  rejects(() => validateDeviceControlResourceIntent({ kind: 'file', selection: 'existing', mimeTypes: ['text/plain', 'text/plain'] }));
  rejects(() => validateDeviceControlArgs('device/control/permission/request', { ...input, target: { kind: 'intent', intent: { kind: 'file', selection: 'create' } } }));
  assert.ok(validateDeviceControlArgs('device/control/permission/request', { ...input, target: { kind: 'intent', intent: { kind: 'app', selection: 'existing', packageHint: 'com.maps' } }, actions: ['observe', 'act'] }));
});

test('UI node actions and coordinates require current observation references', () => {
  for (const operation of ['ui.tap', 'ui.longPress']) {
    assert.ok(validateDeviceControlOperation(operation, { observationId: 'obs', point: { x: 1.5, y: 0, transformId: 'transform' } }));
    for (const input of [{ nodeId: 'n' }, { observationId: 'o' }, { observationId: 'o', nodeId: 'n', point: { x: 0, y: 0, transformId: 't' } }, { observationId: 'o', point: { x: -1, y: 0, transformId: 't' } }, { observationId: 'o', point: { x: 0, y: Infinity, transformId: 't' } }, { observationId: 'o', point: { x: 0, y: 0 } }]) rejects(() => validateDeviceControlOperation(operation, input));
  }
  assert.ok(validateDeviceControlOperation('ui.setText', { observationId: 'o', nodeId: 'n', text: '' }));
  assert.ok(validateDeviceControlOperation('ui.scroll', { observationId: 'o', nodeId: 'n', direction: 'forward' }));
  assert.ok(validateDeviceControlOperation('ui.back', { observationId: 'o' }));
  assert.ok(validateDeviceControlOperation('ui.openApp', { resourceId: 'app:1' }));
  assert.ok(validateDeviceControlOperation('ui.observe', { resourceId: 'app:1', nodes: true, image: true }));
  rejects(() => validateDeviceControlOperation('ui.tap', { observationId: 'o', nodeId: 'n', risk: 'not-submission' }));
  rejects(() => validateDeviceControlOperation('ui.setText', { observationId: 'o', nodeId: 'n', text: 'a'.repeat(DEVICE_CONTROL_LIMITS.maxInputTextChars + 1) }));
});

test('file operations use resource refs, expected versions, scoped destinations and content artifacts', () => {
  const examples = {
    'file.list': { resourceId: 'dir', limit: 1 }, 'file.search': { resourceId: 'dir', query: 'word' },
    'file.read': { resourceId: 'f', offset: 0, maxBytes: 1 }, 'file.create': { resourceId: 'dir', name: 'a.txt', artifactId: 'a' },
    'file.modify': { resourceId: 'f', artifactId: 'a', expectedVersion: 'v' }, 'file.rename': { resourceId: 'f', name: 'b', expectedVersion: 'v' },
    'file.move': { resourceId: 'f', destinationResourceId: 'dir', expectedVersion: 'v' }, 'file.delete': { resourceId: 'f', expectedVersion: 'v' },
    'media.recent': { resourceId: 'media', days: 7, limit: 20 }, 'calendar.upcoming': { resourceId: 'cal', days: 7, limit: 20 },
  };
  for (const [operation, input] of Object.entries(examples)) {
    assert.deepEqual(validateDeviceControlOperation(operation, input), input);
    rejects(() => validateDeviceControlOperation(operation, { ...input, path: '/private' }));
  }
  for (const name of ['../x', '..', '.', 'a/b', 'a\\b']) rejects(() => validateDeviceControlOperation('file.create', { resourceId: 'dir', name, artifactId: 'a' }));
  rejects(() => validateDeviceControlOperation('file.modify', { resourceId: 'f', artifactId: 'a' }));
  rejects(() => validateDeviceControlOperation('file.move', { resourceId: 'f', expectedVersion: 'v' }));
  rejects(() => validateDeviceControlOperation('file.read', { resourceId: 'f', maxBytes: 65537 }));
  rejects(() => validateDeviceControlOperation('file.list', { resourceId: 'f', limit: 0 }));
});

test('artifact data is strict canonical base64, bounded in raw bytes before allocation', () => {
  for (const bad of ['A', 'AAA', 'AA=A', '!!!!', 'AB==', 'AAB=', 'YWJj\n']) rejects(() => decodeDeviceControlChunk(bad));
  assert.deepEqual([...decodeDeviceControlChunk('AA==')], [0]);
  const raw = Buffer.alloc(DEVICE_CONTROL_LIMITS.artifactChunkBytes, 255);
  const frame = makeDeviceControlRequest('rpc:1', 'device/control/artifact/chunk', { ...context, uploadId: 'u'.repeat(128), offset: 0, data: raw.toString('base64') }, caps);
  assert.ok(Buffer.byteLength(encodeFrame(frame)) < MAX_INBOUND_FRAME_BYTES);
  assert.equal(decodeDeviceControlChunk(frame.args.data).length, raw.length);
  rejects(() => decodeDeviceControlChunk(Buffer.alloc(raw.length + 1).toString('base64')), 'device/too-large');
  rejects(() => validateDeviceControlArgs('device/control/artifact/begin', { ...context, mediaType: 'image/png', bytes: DEVICE_CONTROL_LIMITS.artifactMaxBytes + 1, sha256: digest }));
  rejects(() => validateDeviceControlArgs('device/control/artifact/begin', { ...context, mediaType: 'image/png', bytes: 1, sha256: digest.toUpperCase() }));
});

test('artifact reads reject partial, inconsistent and silently truncated windows', () => {
  const input = responseExamples['device/control/artifact/read'];
  assert.deepEqual(validateDeviceControlArtifactRead(input), input);
  for (const change of [{ length: 2 }, { bytes: 4 }, { offset: 1 }, { eof: false }, { length: -1 }, { data: '' }, { data: 'YWJ=' }]) rejects(() => validateDeviceControlArtifactRead({ ...input, ...change }));
  assert.ok(validateDeviceControlArtifactRead({ ...input, data: '', length: 0, bytes: 0, eof: true }));
  rejects(() => validateDeviceControlArtifactRead({ ...input, data: '', length: 0, bytes: 1, eof: false }));
});

test('event receipts are bound to decision, task and generation and never accepted on old connections', () => {
  const event = makeDeviceControlEvent({ taskId: task.taskId, generation: 0, seq: 1, event: { type: 'permission', requestId: 'request:1', decisionId: receipt.decisionId, continuation: receipt } }, caps);
  assert.deepEqual(parseDeviceControlEvent(JSON.parse(encodeFrame(event)), caps), event);
  assert.deepEqual(parseInboundFrame(encodeFrame(event), caps), event);
  rejects(() => parseInboundFrame(encodeFrame(event)), 'protocol/unsupported-capability');
  for (const change of [{ taskId: 'task:2' }, { expectedGeneration: 1 }, { decisionId: 'decision:2' }]) rejects(() => parseDeviceControlEvent({ ...event, event: { ...event.event, continuation: { ...receipt, ...change } } }, caps));
  rejects(() => parseDeviceControlEvent({ ...event, seq: -1 }, caps));
  assert.ok(parseDeviceControlEvent({ ...event, event: { type: 'permission', requestId: 'r' } }, caps));
  rejects(() => parseDeviceControlEvent({ ...event, event: { type: 'permission' } }, caps));
  rejects(() => parseDeviceControlEvent({ ...event, event: { type: 'permission', requestId: 'r', continuation: receipt } }, caps));
  rejects(() => parseDeviceControlEvent({ ...event, event: { type: 'task' } }, caps));
  rejects(() => parseDeviceControlEvent({ ...event, event: { type: 'operation' } }, caps));
  rejects(() => parseDeviceControlEvent({ ...event, event: { type: 'policy' } }, caps));
  assert.ok(makeDeviceControlEvent({ taskId: task.taskId, generation: 0, seq: 2, event: { type: 'operation', operation: summary } }, caps));
  assert.ok(makeDeviceControlEvent({ taskId: task.taskId, generation: 0, seq: 3, event: { type: 'task', state: 'waiting_continuation' } }, caps));
  assert.ok(makeDeviceControlEvent({ taskId: task.taskId, generation: 0, seq: 4, event: { type: 'policy', policyEpoch: 1, settingsRevision: 2 } }, caps));
});

test('task and approval values cannot silently retarget resources or expose invalid receipts', () => {
  for (const state of DEVICE_CONTROL_TASK_STATES) assert.ok(validateDeviceControlTask({ ...task, state }));
  const waiting = { ...task, state: 'waiting_continuation', continuation: receipt };
  assert.ok(validateDeviceControlTask(waiting));
  assert.deepEqual(projectDeviceControlTask(waiting), { ...task, state: 'waiting_continuation' });
  rejects(() => validateDeviceControlTask({ ...task, continuation: receipt }));
  rejects(() => validateDeviceControlTask({ ...waiting, continuation: { ...receipt, expectedGeneration: 1 } }));
  for (const expiresAt of [Date.now(), '', '2026-01-01', 'garbage', '2026-02-29T12:00:00Z', '2026-04-31T12:00:00Z', '2026-12-01T24:00:00Z', '2026-12-01T12:00:00+24:00']) rejects(() => validateDeviceControlContinuation({ ...receipt, expiresAt }));
  assert.ok(validateDeviceControlContinuation({ ...receipt, expiresAt: '2024-02-29T12:00:00.123Z' }));
  rejects(() => validateDeviceControlPermission({ ...permission, state: 'approved' }));
  rejects(() => validateDeviceControlPermission({ ...permission, state: 'approved', target: { kind: 'resource', resourceId: 'file:1' }, resolvedResourceId: 'file:2', decisionId: 'd' }));
  assert.ok(validateDeviceControlPermission({ ...permission, state: 'approved', resolvedResourceId: 'file:1', decisionId: 'd' }));
  rejects(() => validateDeviceControlPermission({ ...permission, lifetime: 'persistent' }));
});

test('operation effects distinguish accepted, dispatched, settled and unknown results', () => {
  for (const phase of ['accepted', 'waiting', 'ready']) {
    assert.ok(validateDeviceControlOperationValue({ ...operation, phase, effect: 'not_started' }));
    rejects(() => validateDeviceControlOperationValue({ ...operation, phase }));
  }
  assert.ok(validateDeviceControlOperationValue({ ...operation, phase: 'dispatched', effect: 'unknown' }));
  rejects(() => validateDeviceControlOperationValue({ ...operation, phase: 'dispatched', effect: 'not_started' }));
  rejects(() => validateDeviceControlOperationValue({ ...operation, effect: 'unknown', result: { text: 'secret' } }));
  rejects(() => validateDeviceControlOperationValue({ ...operation, waiting: { kind: 'authorization' } }));
  assert.ok(validateDeviceControlOperationValue({ ...operation, phase: 'waiting', effect: 'not_started', waiting: { kind: 'authorization', requestId: 'r', actions: ['read'], lifetime: 'task' } }));
});

test('reconnection ledger is strictly content-free and cannot carry continuation or raw error details', () => {
  assert.deepEqual(validateDeviceControlLedger(ledger), ledger);
  for (const addition of [{ result: { text: 'secret' } }, { continuation: receipt }, { contentAvailable: true }, { image: { data: 'secret' } }, { taskState: 'ready' }]) rejects(() => validateDeviceControlLedger({ ...ledger, ...addition }));
  rejects(() => validateDeviceControlLedger({ ...ledger, operation: { ...summary, result: { text: 'secret' } } }));
  rejects(() => validateDeviceControlLedger({ ...ledger, operation: { ...summary, error: { code: 'device/result-unknown', message: 'unknown', retryable: false, details: { input: 'secret' } } } }));
});

test('image dimensions and transforms stay within finite pixel, byte and scale budgets', () => {
  const image = { artifactId: 'i', mediaType: 'image/jpeg', width: 1080, height: 2400, bytes: 100000, sha256: digest, imageToScreen: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 } };
  assert.deepEqual(validateDeviceControlImage(image), image);
  rejects(() => validateDeviceControlImage({ ...image, width: 65536, height: 65536 }), 'device/too-large');
  for (const change of [{ width: 0 }, { mediaType: 'text/plain' }, { data: 'inline screenshot' }, { sha256: 'bad' }, { bytes: DEVICE_CONTROL_LIMITS.artifactMaxBytes + 1 }]) rejects(() => validateDeviceControlImage({ ...image, ...change }));
  for (const change of [{ scaleX: 0 }, { scaleY: -1 }, { offsetX: Infinity }, { offsetY: NaN }]) rejects(() => validateDeviceControlImage({ ...image, imageToScreen: { ...image.imageToScreen, ...change } }));
});

test('negotiation can only narrow budgets and serialized limits count UTF-8 bytes', () => {
  assert.equal(negotiateDeviceControlLimits({ artifactChunkBytes: 32768 }, { artifactChunkBytes: 8192 }).artifactChunkBytes, 8192);
  assert.equal(negotiateDeviceControlLimits({ artifactChunkBytes: 1e9 }).artifactChunkBytes, DEVICE_CONTROL_LIMITS.artifactChunkBytes);
  for (const artifactChunkBytes of [-1, 0, 1.1, NaN, Infinity, '65536']) rejects(() => negotiateDeviceControlLimits({ artifactChunkBytes }));
  for (const maxBytes of [-1, 0, NaN, Infinity, MAX_INBOUND_FRAME_BYTES + 1]) rejects(() => assertDeviceControlFrameBudget({}, maxBytes));
  for (const maxBytes of [-1, 0, NaN, Infinity, DEVICE_CONTROL_LIMITS.artifactChunkBytes + 1]) rejects(() => decodeDeviceControlChunk('AA==', maxBytes));
  assertDeviceControlFrameBudget({ text: 'a' }, 12);
  rejects(() => assertDeviceControlFrameBudget({ text: '中' }, 12), 'device/too-large');
  rejects(() => assertDeviceControlFrameBudget({ text: 'x'.repeat(MAX_INBOUND_FRAME_BYTES) }), 'device/too-large');
});

test('active task discovery metadata cannot carry locators, duplicates, unbounded results or terminal content', () => {
  const resource = { resourceId: 'file:1', kind: 'file', displayName: '账单.csv', actions: ['read'] };
  const request = { requestId: 'request:1', state: 'approved', resolvedResourceId: 'file:1', actions: ['read'] };
  const value = { ...task, resources: [resource], requests: [request] };
  assert.deepEqual(validateDeviceControlTask(value), value);
  assert.deepEqual(projectDeviceControlTask(value), value);
  for (const field of ['uri', 'path', 'sourceId', 'locator', 'systemActions']) rejects(() => validateDeviceControlTask({ ...value, resources: [{ ...resource, [field]: 'secret' }] }));
  rejects(() => validateDeviceControlTask({ ...value, resources: [resource, resource] }));
  rejects(() => validateDeviceControlTask({ ...value, requests: [request, request] }));
  rejects(() => validateDeviceControlTask({ ...value, requests: [{ ...request, resolvedResourceId: undefined }] }));
  rejects(() => validateDeviceControlTask({ ...value, resources: [{ ...resource, kind: 'app' }] }));
  rejects(() => validateDeviceControlTask({ ...value, resources: Array.from({ length: 201 }, (_, index) => ({ ...resource, resourceId: 'file:' + index })) }));
  rejects(() => projectDeviceControlTask({ ...task, sourceId: 'forged' }));
  for (const state of ['succeeded', 'failed', 'cancelled', 'expired']) rejects(() => validateDeviceControlTask({ ...value, state }));
});

test('all v2 operation errors are nonfatal and ambiguous effects never request automatic retry', () => {
  for (const code of ['device/permission-expired', 'device/permission-revoked', 'device/stale-observation', 'device/control-busy', 'device/locked', 'device/model-unsupported', 'device/capture-unavailable', 'device/submission-checkpoint-required', 'device/intent-not-resolved', 'device/selection-changed', 'device/continuation-invalid', 'device/result-unknown', 'device/task-not-found', 'device/task-ended', 'device/artifact-unavailable']) {
    assert.ok(ERROR_DEFINITIONS[code], code); assert.equal(FATAL_CODES.has(code), false, code); assert.equal(ERROR_DEFINITIONS[code].retryable, false, code);
  }
});

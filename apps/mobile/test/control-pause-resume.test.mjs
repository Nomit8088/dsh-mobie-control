import test from 'node:test';
import assert from 'node:assert/strict';
import { createControlService, projectControlEvent } from '../src/device/control-service.ts';
import { parseDeviceControlEvent, validateDeviceControlValue, CAP_DEVICE_CONTROL_V2 } from '@dsh-mobile/protocol';

const owner = { ownerId: 'owner:pause', ownerEpoch: 1, originInputId: 'input:pause', sessionId: 'session', agentId: 'agent', hostBootId: 'boot' };
const app = { resourceId: 'app:maps', kind: 'app', displayName: 'Maps', packageName: 'example.maps', userId: 'serial:0', systemActions: ['observe', 'act'] };
const file = { resourceId: 'file:a', kind: 'file', displayName: 'a.txt', locator: { uri: 'content://docs/document/a', provider: 'docs', documentId: 'a' }, systemActions: ['read'] };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

async function harness(t, options = {}) {
  const memory = options.memory ?? new Map(), contexts = new Map(), calls = [], invalidations = [], revocations = [], events = [];
  let serial = 0, clock = 1000;
  const storage = {
    get: async key => memory.get(key) ?? null,
    set: async (key, value) => { memory.set(key, value); },
    delete: async key => { memory.delete(key); },
    keys: async () => [...memory.keys()],
  };
  const native = {
    installContext: async context => { contexts.set(context.taskId, structuredClone(context)); },
    invalidateTask: async taskId => { invalidations.push(taskId); contexts.delete(taskId); },
    revokeTask: async taskId => { revocations.push(taskId); contexts.delete(taskId); },
    checkContext: async context => {
      if (contexts.get(context.taskId)?.generation !== context.generation) throw Object.assign(Error('native generation expired'), { code: 'device/permission-revoked' });
    },
    execute: async input => {
      calls.push(input);
      if (options.execute) return options.execute(input);
      if (input.operation === 'ui.observe') return { effect: 'executed', result: { observationId: 'obs:' + calls.length, packageName: app.packageName, userId: app.userId, nodes: [{ nodeId: 'node:one' }] } };
      return { effect: 'executed', result: { data: 'c2VjcmV0', version: 'v1' } };
    },
  };
  const service = await createControlService({ storage, native, id: () => String(++serial), now: () => clock, onEvent: value => events.push(value), taskTtlMs: 10000, requestTtlMs: 5000, leaseTtlMs: 3000 });
  t.after(() => service.dispose());
  const caller = await service.connectSource(options.remote ? { sourceId: 'host:a', kind: 'host', connectionId: 'connection:a', authLeaseExpiresAt: clock + (options.authLeaseMs ?? 100000) } : { sourceId: 'local:assistant', kind: 'local' });
  const sourceId = options.remote ? 'host:a' : 'local:assistant';
  await service.registerResource(file); await service.registerResource(app);
  if (!options.noGrant) {
    await service.grant({ sourceId, resourceId: file.resourceId, actions: ['read'] });
    await service.grant({ sourceId, resourceId: app.resourceId, actions: ['observe', 'act'] });
  }
  const task = await service.open(caller, { deviceId: 'phone', owner });
  const execute = (operationId, operation = 'file.read', input = { resourceId: file.resourceId }, generation = task.generation) => service.execute(caller, { taskId: task.taskId, taskGeneration: generation, operationId, operation, input });
  const status = () => service.status(caller, task.taskId, owner);
  const continueReceipt = (receipt, overrides = {}) => service.continueTask(caller, { taskId: task.taskId, expectedGeneration: receipt.expectedGeneration, continuationId: receipt.continuationId, decisionId: receipt.decisionId, owner, ...overrides });
  const pause = generation => service.pauseTask(task.taskId, generation ?? task.generation);
  const resume = async generation => {
    await service.resumeTask(task.taskId, generation);
    return (await status()).continuation;
  };
  return { service, caller, task, sourceId, memory, storage, native, contexts, calls, invalidations, revocations, events, execute, status, continueReceipt, pause, resume, advance: ms => { clock += ms; } };
}

test('pause keeps task identity, temporary grants and deadline; resume mints one trusted original-owner receipt', async t => {
  const h = await harness(t, { noGrant: true });
  const request = await h.service.requestAccess(h.caller, { taskId: h.task.taskId, requestKey: 'temporary', target: { kind: 'resource', resourceId: file.resourceId }, actions: ['read'] });
  await h.service.decideRequest({ requestId: request.requestId, selectionRevision: 0, decision: 'approved' });
  const approved = (await h.status()).continuation;
  const ready = await h.continueReceipt(approved);
  const before = await h.service.snapshot();
  const paused = await h.pause(ready.generation);
  assert.equal(paused.state, 'paused_user'); assert.equal(paused.generation, ready.generation + 1);
  assert.ok(h.invalidations.includes(h.task.taskId)); assert.equal(h.revocations.length, 0, 'pause uses reusable invalidation, never terminal revoke');
  const after = await h.service.snapshot();
  for (const key of ['taskId', 'ownerId', 'ownerEpoch', 'originInputId', 'sessionId', 'agentId', 'hostBootId', 'sourceId', 'connectionId', 'createdAt', 'deadlineAt', 'policyEpoch']) assert.deepEqual(after.tasks[0][key], before.tasks[0][key], key);
  assert.deepEqual(after.grants, before.grants); assert.equal(after.tasks[0].deadlineAt, h.task.deadlineAt);
  h.advance(1000);
  const receipt = await h.resume(paused.generation);
  assert.equal(receipt.reason, 'user_resume'); assert.equal(receipt.ownerId, owner.ownerId); assert.equal(receipt.expectedGeneration, paused.generation);
  assert.equal(receipt.connectionId, h.task.connectionId); assert.equal(receipt.expiresAt, 7000);
  assert.equal(h.calls.length, 0); assert.equal((await h.status()).state, 'waiting_continuation');
  assert.equal((await h.service.snapshot()).continuations.length, 0, 'UI snapshot never reveals receipt');
  assert.equal((await h.service.status(h.caller, h.task.taskId)).continuation, undefined, 'receipt requires trusted owner binding');
  for (const patch of [{ owner: { ...owner, agentId: 'other' } }, { owner: { ...owner, hostBootId: 'old-boot' } }, { expectedGeneration: ready.generation }, { decisionId: 'decision:forged' }]) await assert.rejects(h.continueReceipt(receipt, patch), { code: 'device/continuation-invalid' });
  const continued = await h.continueReceipt(receipt);
  assert.equal(continued.generation, paused.generation + 1); assert.equal(continued.state, 'ready'); assert.equal(continued.deadlineAt, h.task.deadlineAt);
  assert.equal((await h.continueReceipt(receipt)).alreadyConsumed, true); assert.equal(h.calls.length, 0, 'continuation never dispatches');
  await h.execute('new-read', 'file.read', { resourceId: file.resourceId }, continued.generation); await h.service.waitForIdle();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].context.generation, continued.generation);
  assert.deepEqual((await h.service.snapshot()).grants, before.grants);
});

test('pause before native context installation completes settles not_started and never enters native execute', async t => {
  const h = await harness(t), entered = deferred(), gate = deferred();
  const install = h.native.installContext;
  h.native.installContext = async context => { entered.resolve(); await gate.promise; await install(context); };
  await h.execute('before-install'); await entered.promise;
  const pausing = h.pause();
  assert.deepEqual(h.invalidations, [h.task.taskId], 'native barrier starts before the queued transaction');
  gate.resolve(); const paused = await pausing; await h.service.waitForIdle();
  const op = await h.service.operationGet(h.caller, h.task.taskId, 'before-install');
  assert.equal(op.phase, 'settled'); assert.equal(op.effect, 'not_started'); assert.equal(op.contentAvailable, false); assert.equal(h.calls.length, 0);
  const receipt = await h.resume(paused.generation); await h.continueReceipt(receipt); await h.service.waitForIdle();
  assert.equal(h.calls.length, 0, 'resume does not replay an accepted operation');
});

test('pause fences a journaled operation while dispatch commit awaits storage', async t => {
  const h = await harness(t), entered = deferred(), gate = deferred(), set = h.storage.set;
  let intercepted = false;
  h.storage.set = async (key, value) => {
    if (!intercepted && JSON.parse(value).operations.some(op => op.phase === 'dispatched')) { intercepted = true; entered.resolve(); await gate.promise; }
    return set(key, value);
  };
  await h.execute('before-dispatch'); await entered.promise;
  const pausing = h.pause(); gate.resolve(); await pausing; await h.service.waitForIdle();
  assert.equal(h.calls.length, 0, 'native is never entered after pause began, even with a durable dispatch journal');
  assert.equal((await h.service.operationGet(h.caller, h.task.taskId, 'before-dispatch')).effect, 'unknown', 'a durable dispatched ledger remains conservatively unknown');
});

test('pause after dispatch settles unknown; late native success cannot overwrite it after resume', async t => {
  const entered = deferred(), work = deferred();
  const h = await harness(t, { execute: () => { entered.resolve(); return work.promise; } });
  await h.execute('in-flight'); await entered.promise;
  const paused = await h.pause();
  let op = await h.service.operationGet(h.caller, h.task.taskId, 'in-flight');
  assert.equal(op.effect, 'unknown'); assert.equal(op.verification, 'not_checked'); assert.equal(op.error.code, 'device/result-unknown');
  const receipt = await h.resume(paused.generation); await h.continueReceipt(receipt);
  work.resolve({ effect: 'executed', verification: 'passed', result: { text: 'late private text' } }); await h.service.waitForIdle();
  op = await h.service.operationGet(h.caller, h.task.taskId, 'in-flight');
  assert.equal(op.effect, 'unknown'); assert.equal(op.error.code, 'device/result-unknown'); assert.equal(op.contentAvailable, false); assert.equal(op.result, undefined); assert.equal(h.calls.length, 1);
  assert.ok(!JSON.stringify([...h.memory.values()]).includes('late private text'));
});

test('pause cancels authorization and old callbacks; resume never reuses cancelled cards or old receipts', async t => {
  const h = await harness(t, { noGrant: true });
  await h.execute('waiting');
  const request = (await h.service.snapshot()).requests[0];
  const paused = await h.pause();
  const snapshot = await h.service.snapshot();
  assert.equal(snapshot.requests[0].state, 'cancelled'); assert.equal(snapshot.requests[0].reason, 'user_paused'); assert.equal(snapshot.operations[0].effect, 'not_started');
  await assert.rejects(h.service.selectRequest(request.requestId, file), { code: 'device/conflict' });
  await assert.rejects(h.service.decideRequest({ requestId: request.requestId, selectionRevision: 0, decision: 'approved' }), { code: 'device/permission-expired' });
  const receipt = await h.resume(paused.generation); const ready = await h.continueReceipt(receipt);
  await assert.rejects(h.service.decideRequest({ requestId: request.requestId, selectionRevision: 0, decision: 'approved' }), { code: 'device/permission-expired' });
  const request2 = await h.service.requestAccess(h.caller, { taskId: h.task.taskId, taskGeneration: ready.generation, requestKey: request.requestKeys[0], target: request.target, actions: ['read'] });
  assert.notEqual(request2.requestId, request.requestId); assert.equal(request2.state, 'pending'); assert.equal((await h.service.snapshot()).grants.length, 0); assert.equal(h.calls.length, 0);
});

test('paused tasks reject execution, access requests, artifacts and previously approved continuation receipts', async t => {
  const h = await harness(t, { noGrant: true });
  const request = await h.service.requestAccess(h.caller, { taskId: h.task.taskId, requestKey: 'approve', target: { kind: 'resource', resourceId: file.resourceId }, actions: ['read'] });
  await h.service.decideRequest({ requestId: request.requestId, selectionRevision: 0, decision: 'approved' });
  const oldReceipt = (await h.status()).continuation;
  const upload = await h.service.artifactBegin(h.caller, { taskId: h.task.taskId, totalBytes: 1, sha256: 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb', mediaType: 'text/plain' });
  const paused = await h.pause();
  const input = { taskId: h.task.taskId, taskGeneration: paused.generation };
  for (const operation of [
    () => h.execute('denied'),
    () => h.service.requestAccess(h.caller, { ...input, requestKey: 'paused-access', target: { kind: 'resource', resourceId: file.resourceId }, actions: ['read'] }),
    () => h.continueReceipt(oldReceipt),
    () => h.service.artifactChunk(h.caller, { ...input, uploadId: upload.uploadId, offset: 0, data: 'YQ==' }),
    () => h.service.artifactSeal(h.caller, { ...input, uploadId: upload.uploadId }),
    () => h.service.readArtifact(h.caller, { ...input, artifactId: upload.uploadId }),
    () => h.service.artifactBegin(h.caller, { ...input, totalBytes: 1, sha256: 'a'.repeat(64), mediaType: 'text/plain' }),
  ]) await assert.rejects(operation(), { code: 'device/continuation-invalid' });
  assert.equal((await h.status()).continuation, undefined); assert.equal((await h.status()).state, 'paused_user');
  assert.equal((await h.service.snapshot()).requests.length, 1); assert.equal(h.calls.length, 0);
});

test('resume receipt is not usable as permission to execute or request access until trusted continuation consumes it', async t => {
  const h = await harness(t); const paused = await h.pause(); await h.resume(paused.generation);
  await assert.rejects(h.execute('early', 'file.read', { resourceId: file.resourceId }, paused.generation), { code: 'device/continuation-invalid' });
  await assert.rejects(h.service.requestAccess(h.caller, { taskId: h.task.taskId, taskGeneration: paused.generation, requestKey: 'early', target: { kind: 'resource', resourceId: file.resourceId }, actions: ['read'] }), { code: 'device/continuation-invalid' });
  assert.equal((await h.status()).state, 'waiting_continuation'); assert.equal(h.calls.length, 0);
});

test('resume requires a fresh observation for UI actions, clears old content and releases the UI lease', async t => {
  const h = await harness(t);
  await h.execute('old-observation', 'ui.observe', { resourceId: app.resourceId }); await h.service.waitForIdle();
  assert.equal((await h.service.operationGet(h.caller, h.task.taskId, 'old-observation')).contentAvailable, true);
  const paused = await h.pause();
  assert.equal((await h.service.snapshot()).lease, undefined);
  assert.equal((await h.service.operationGet(h.caller, h.task.taskId, 'old-observation')).contentAvailable, false);
  const other = await h.service.open(h.caller, { deviceId: 'phone', owner: { ...owner, ownerId: 'owner:other', originInputId: 'input:other', agentId: 'other-agent' } });
  await h.service.execute(h.caller, { taskId: other.taskId, taskGeneration: other.generation, operationId: 'other-observe', operation: 'ui.observe', input: { resourceId: app.resourceId } }); await h.service.waitForIdle();
  await h.service.close(h.caller, other.taskId);
  const ready = await h.continueReceipt(await h.resume(paused.generation));
  await assert.rejects(h.execute('stale', 'ui.tap', { observationId: 'obs:1', nodeId: 'node:one' }, ready.generation), { code: 'device/stale-observation' });
  await assert.rejects(h.execute('open-before-observe', 'ui.openApp', { resourceId: app.resourceId }, ready.generation), { code: 'device/stale-observation' });
  await h.execute('new-observe', 'ui.observe', { resourceId: app.resourceId }, ready.generation); await h.service.waitForIdle();
  const observation = (await h.service.operationGet(h.caller, h.task.taskId, 'new-observe')).result;
  await h.execute('new-tap', 'ui.tap', { observationId: observation.observationId, nodeId: 'node:one' }, ready.generation); await h.service.waitForIdle();
  assert.deepEqual(h.calls.map(call => call.operation), ['ui.observe', 'ui.observe', 'ui.observe', 'ui.tap']);
  assert.equal(h.calls.at(-1).context.generation, ready.generation);
  assert.ok(h.calls.at(-1).context.leaseFence > h.calls[0].context.leaseFence, 'resume acquires a new UI fence');
  assert.ok(h.calls.at(-1).context.leaseExpiresAt > 1000, 'new observation installs a live UI lease');
});

test('pause blocks content already awaiting the native release gate', async t => {
  const h = await harness(t); await h.execute('read'); await h.service.waitForIdle();
  const entered = deferred(), gate = deferred(); let first = true;
  h.native.checkContext = async () => { if (first) { first = false; entered.resolve(); await gate.promise; } };
  const reading = h.service.operationGet(h.caller, h.task.taskId, 'read'); await entered.promise;
  const paused = h.pause(); gate.resolve();
  await assert.rejects(reading, { code: 'device/permission-expired' }); await paused;
  assert.equal((await h.service.operationGet(h.caller, h.task.taskId, 'read')).contentAvailable, false);
});

test('pause blocks content while the durable return transaction awaits storage', async t => {
  const h = await harness(t); await h.execute('read'); await h.service.waitForIdle();
  const entered = deferred(), gate = deferred(), set = h.storage.set; let first = true;
  h.storage.set = async (key, value) => { if (first) { first = false; entered.resolve(); await gate.promise; } return set(key, value); };
  const reading = h.service.operationGet(h.caller, h.task.taskId, 'read'); await entered.promise;
  const paused = h.pause(); gate.resolve();
  await assert.rejects(reading, { code: 'device/continuation-invalid' }); await paused;
});

test('stale CAS and duplicate resume cannot alter a newer generation or issue extra receipts', async t => {
  const h = await harness(t); const paused = await h.pause();
  await assert.rejects(h.pause(h.task.generation), { code: 'device/continuation-invalid' });
  assert.equal(h.invalidations.length, 1, 'stale pause cannot touch native state');
  assert.equal((await h.pause(paused.generation)).generation, paused.generation, 'same-generation paused UI is idempotent');
  await assert.rejects(h.resume(h.task.generation), { code: 'device/continuation-invalid' });
  const results = await Promise.allSettled([h.resume(paused.generation), h.resume(paused.generation)]);
  assert.equal(results.filter(value => value.status === 'fulfilled').length, 1);
  const receipt = (await h.status()).continuation;
  const consumed = await Promise.all([h.continueReceipt(receipt), h.continueReceipt(receipt)]);
  assert.deepEqual(consumed.map(value => value.generation), [paused.generation + 1, paused.generation + 1]);
  assert.equal(consumed[1].alreadyConsumed, true);
  assert.equal(h.events.filter(event => event.reason === 'user_resume').length, 1); assert.equal(h.calls.length, 0);
});

test('pause during the trusted continuation native barrier prevents that continuation from reviving the task', async t => {
  const h = await harness(t); const paused = await h.pause(); const receipt = await h.resume(paused.generation);
  const entered = deferred(), gate = deferred(), invalidate = h.native.invalidateTask; let first = true;
  h.native.invalidateTask = async taskId => { if (first) { first = false; entered.resolve(); await gate.promise; } return invalidate(taskId); };
  const continuing = h.continueReceipt(receipt); await entered.promise;
  const repausing = h.pause(paused.generation); gate.resolve();
  await assert.rejects(continuing, { code: 'device/permission-expired' });
  const pausedAgain = await repausing;
  assert.equal(pausedAgain.state, 'paused_user'); assert.equal(pausedAgain.generation, paused.generation + 1);
  assert.equal((await h.status()).continuation, undefined);
  await assert.rejects(h.continueReceipt(receipt), { code: 'device/continuation-invalid' });
  assert.equal(h.calls.length, 0);
});

test('late locked-screen outcome after pause cannot replace the paused state or issue a continuation', async t => {
  const entered = deferred(), work = deferred();
  const h = await harness(t, { execute: () => { entered.resolve(); return work.promise; } });
  await h.execute('locked', 'ui.observe', { resourceId: app.resourceId }); await entered.promise;
  const paused = await h.pause();
  work.resolve({ effect: 'not_started', error: { code: 'device/locked', retryable: false } }); await h.service.waitForIdle();
  assert.equal((await h.status()).state, 'paused_user'); assert.equal((await h.status()).generation, paused.generation);
  assert.equal((await h.status()).continuation, undefined);
  assert.equal((await h.service.operationGet(h.caller, h.task.taskId, 'locked')).effect, 'unknown');
});

test('new OS selections after resume do not merge into cards cancelled by pause', async t => {
  const h = await harness(t, { noGrant: true });
  const args = { taskId: h.task.taskId, requestKey: 'pick', target: { kind: 'intent', intent: { kind: 'file', selection: 'existing' } }, actions: ['read'] };
  const old = await h.service.requestAccess(h.caller, args); await h.service.selectRequest(old.requestId, file);
  const paused = await h.pause(); const ready = await h.continueReceipt(await h.resume(paused.generation));
  const next = await h.service.requestAccess(h.caller, { ...args, taskGeneration: ready.generation });
  const selected = await h.service.selectRequest(next.requestId, file);
  assert.equal(selected.requestId, next.requestId); assert.notEqual(selected.requestId, old.requestId); assert.equal(selected.state, 'pending');
  await h.service.decideRequest({ requestId: next.requestId, selectionRevision: selected.selectionRevision, decision: 'approved' });
  assert.ok((await h.status()).continuation); assert.equal((await h.service.snapshot()).grants.length, 1);
});

test('expired, revoked, disconnected, settings-changed or stopped paused tasks cannot resume', async t => {
  for (const mode of ['deadline', 'revoke', 'source', 'disconnect', 'settings', 'global-pause', 'stop', 'new-goal']) await t.test(mode, async child => {
    const h = await harness(child, { remote: mode === 'disconnect' }); const paused = await h.pause();
    if (mode === 'deadline') h.advance(10001);
    if (mode === 'revoke') await h.service.revoke({ sourceId: h.sourceId, resourceId: file.resourceId });
    if (mode === 'source') await h.service.setSourceEnabled(h.sourceId, false);
    if (mode === 'disconnect') await h.service.disconnect(h.caller);
    if (mode === 'settings') await h.service.updateSettings({ confirmFinalSubmission: true });
    if (mode === 'global-pause') await h.service.updateSettings({ paused: true });
    if (mode === 'stop') await h.service.stopTask(h.task.taskId);
    if (mode === 'new-goal') await h.service.open(h.caller, { deviceId: 'phone', owner: { ...owner, ownerId: 'new-goal', originInputId: 'new-input' } });
    await assert.rejects(h.resume(paused.generation), { code: 'device/continuation-invalid' });
    assert.equal(h.events.filter(event => event.reason === 'user_resume').length, 0); assert.equal(h.calls.length, 0);
  });
});

test('remote connection authorization expiry while paused prevents receipt issuance and continuation', async t => {
  for (const afterResume of [false, true]) await t.test(afterResume ? 'after-receipt' : 'before-receipt', async child => {
    const h = await harness(child, { remote: true, authLeaseMs: 2000 }); const paused = await h.pause();
    const receipt = afterResume ? await h.resume(paused.generation) : undefined;
    h.advance(2001);
    if (receipt) await assert.rejects(h.continueReceipt(receipt), { code: 'device/identity-invalid' });
    else await assert.rejects(h.resume(paused.generation), { code: 'device/continuation-invalid' });
    const snapshot = await h.service.snapshot(); assert.equal(snapshot.tasks[0].state, 'failed'); assert.equal(snapshot.tasks[0].reason, 'connection_lost');
    assert.equal(snapshot.continuations.length, 0); assert.equal(h.calls.length, 0);
  });
});

test('process restart settles a paused task terminal and never restores a resume receipt', async t => {
  const h = await harness(t); const paused = await h.pause();
  const native = { installContext: async () => {}, revokeTask: async () => {}, execute: async () => { throw Error('unexpected replay'); } };
  const restarted = await createControlService({ storage: h.storage, native, now: () => 1000 });
  t.after(() => restarted.dispose());
  await assert.rejects(restarted.resumeTask(h.task.taskId, paused.generation), { code: 'device/continuation-invalid' });
  const snapshot = await restarted.snapshot(); assert.equal(snapshot.tasks[0].state, 'failed'); assert.equal(snapshot.tasks[0].reason, 'process_restarted'); assert.equal(snapshot.continuations.length, 0);
});

test('resume receipt expiry cannot be bypassed or extend the original deadline', async t => {
  const h = await harness(t); const paused = await h.pause(); const receipt = await h.resume(paused.generation);
  h.advance(5001);
  await assert.rejects(h.continueReceipt(receipt), { code: 'device/continuation-invalid' });
  assert.equal((await h.status()).deadlineAt, h.task.deadlineAt); assert.equal(h.calls.length, 0);
});

test('pause/resume events preserve contiguous seq and strict wire receipt format; RPC cannot resume', async t => {
  const h = await harness(t, { remote: true }); const paused = await h.pause(); const receipt = await h.resume(paused.generation);
  const wire = h.events.map(projectControlEvent).filter(Boolean);
  for (const event of wire) parseDeviceControlEvent(event, [CAP_DEVICE_CONTROL_V2]);
  assert.deepEqual(wire.map(event => event.seq), wire.map((_, i) => i + 1));
  const event = wire.find(value => value.event.reason === 'user_resume');
  assert.equal(event.event.type, 'permission'); assert.equal(event.generation, paused.generation); assert.equal((await h.status()).state, 'waiting_continuation');
  assert.equal(event.event.continuation.expectedGeneration, paused.generation); assert.equal(event.event.continuation.ownerId, owner.ownerId);
  assert.equal(event.event.continuation.reason, undefined); assert.equal(event.event.continuation.sourceId, undefined); assert.equal(event.event.continuation.connectionId, undefined);
  assert.equal((await h.service.snapshot()).requests.length, 0, 'resume does not create a permission card');
  validateDeviceControlValue('device/control/status', await h.service.rpc(h.caller, 'device/control/status', { taskId: h.task.taskId, owner }));
  await assert.rejects(h.service.rpc(h.caller, 'device/control/resume', { taskId: h.task.taskId, expectedGeneration: paused.generation }), { code: 'device/unknown-tool' });
  await h.continueReceipt(receipt);
});

import assert from 'node:assert/strict';
import { mkdirSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkTaskExecution, taskIsolationCapability } from '../lib/task-execution-isolation.js';
import { isolationFixture } from './fixtures/s6-execution-isolation.mjs';

const denied = reason => ({ state: 'unavailable', reason, enforceableActions: [] });

test('S6 platform, legacy write switch and self-reported native support cannot enable execution', async t => {
  assert.equal(taskIsolationCapability('darwin'), 'unavailable');
  for (const platform of ['win32', 'linux', 'freebsd']) assert.equal(taskIsolationCapability(platform), 'unsupported');
  const f = isolationFixture(t);
  f.request.platformTaskWritesEnabled = true;
  for (const adapter of [undefined, { ...f.adapter, mode: 'native' }, { ...f.adapter, platform: 'other' }]) {
    const result = await checkTaskExecution(f.request, adapter);
    assert.ok(['unsupported', 'unavailable'].includes(result.state));
    assert.deepEqual(result.enforceableActions, []);
  }
  assert.equal(f.context.establishments, 0);
  assert.deepEqual(await f.preflight(), { state: 'simulated', reason: 'simulation', enforceableActions: [] });
  assert.deepEqual(f.dsh.counts, { created: 0, prompts: 0, actions: 0 });
});

test('S6 inspect cannot authorize writes, tools, references or decisions', async t => {
  const f = isolationFixture(t);
  for (const overrides of [{ action: 'writeCode' }, { action: 'test' }, { action: 'publishMR' }, { action: 'discuss' },
    { tools: ['write'] }, { tools: ['read'] }, { fileReferenceIds: ['opaque'] }, { pendingApproval: true }, { pendingQuestion: true },
    { tools: undefined }, { pendingApproval: undefined }]) {
    assert.deepEqual(await checkTaskExecution({ ...f.request, ...overrides }, f.adapter), denied('policy'));
  }
  assert.equal(f.context.establishments, 0);
  f.boundary.readOnly = false;
  assert.deepEqual(await f.preflight(), denied('establishment'));
});

test('S6 executor identity, boundary, lifecycle and authorization must survive establishment', async t => {
  const f = isolationFixture(t);
  for (const patch of [{ active: false }, { containsDescendants: false }, { executorIdentity: 'other' },
    { target: { ...f.request.target, workspaceId: 'alias' } }, { target: { ...f.request.target, commandId: 'other' } }]) {
    assert.deepEqual(await checkTaskExecution(f.request, { ...f.adapter, establish: () => ({ ...f.boundary, ...patch }) }), denied('establishment'));
  }
  for (const [property, reason] of [['establish', 'establishment'], ['observe', 'lifecycle']]) {
    assert.deepEqual(await checkTaskExecution(f.request, { ...f.adapter, [property]: () => undefined }), denied(reason));
    assert.deepEqual(await checkTaskExecution(f.request, { ...f.adapter, [property]: () => { throw Error('no adapter'); } }), denied('adapter'));
  }
  const original = structuredClone(f.context.authorization);
  for (const change of [a => a.target.grantEpoch++, a => a.executorIdentity = 'changed', () => f.context.authorization = undefined]) {
    f.context.authorization = structuredClone(original);
    const adapter = { ...f.adapter, establish: () => { change(f.context.authorization); return f.boundary; } };
    assert.deepEqual(await checkTaskExecution(f.request, adapter), denied('authority'));
  }
  assert.equal(f.ledger.active().length, 1);
  assert.deepEqual(f.dsh.counts, { created: 0, prompts: 0, actions: 0 });
});

test('S6 recheck after asynchronous session observation and before boundary establishment', async t => {
  const f = isolationFixture(t);
  f.request.environment.sessionReady = async () => { f.context.authorization.target.grantEpoch++; return true; };
  assert.deepEqual(await f.preflight(), denied('authority'));
  assert.equal(f.context.establishments, 0);
});

test('S6 stale environment, unverified session, occupied ledger and malformed adapter never reach establishment', async t => {
  const f = isolationFixture(t);
  for (const patch of [{ current: () => false }, { sessionReady: async () => false }, { identity: 'other' },
    { environmentRevision: 99 }, { policyRevision: 99 }]) {
    const request = { ...f.request, environment: { ...f.request.environment, ...patch } };
    assert.deepEqual(await checkTaskExecution(request, f.adapter), denied('workspace'));
  }
  assert.deepEqual(await checkTaskExecution(f.request, { get mode() { throw Error('broken'); } }), denied('adapter'));
  f.fence.externalWriters = 'busy';
  assert.deepEqual(await f.preflight(), denied('claim'));
  f.fence.externalWriters = 'idle';
  f.context.run = 'unknown';
  assert.deepEqual(await f.preflight(), denied('claim'));
  f.context.run = 'notStarted';
  f.fence.descendants.set('request', 'unknown');
  assert.deepEqual(await f.preflight(), denied('claim'));
  assert.equal(f.context.establishments, 0);
});

test('S6 physical aliases, child, parent, shared resources and a second connection all see the original claim', t => {
  const f = isolationFixture(t);
  const { root, wt1, wt2, testDb } = f.tree;
  const child = join(wt1, 'child'), alias = join(root, 'alias');
  mkdirSync(child);
  symlinkSync(wt1, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const second = f.open();
  const dir = path => ({ kind: 'directory', path });
  for (const resources of [[dir(wt1)], [dir(alias)], [dir(child)], [dir(root)], [dir(wt2), { kind: 'databaseFile', path: testDb }],
    [dir(wt2), { kind: 'service', id: 'SHARED' }], [dir(wt2), { kind: 'port', port: 40124 }]]) {
    assert.equal(second.conflicts(resources).state, 'conflict');
    assert.equal(second.acquire({ owner: 'another', taskId: 'other', ownerRunId: 'other', resources }).reason, 'claim');
  }
  assert.equal(second.conflicts([dir(wt2)]).state, 'clear');
  assert.deepEqual(second.active(), [f.request.target.claim]);
});

test('S6 missing or changed original workspace cannot borrow another entry with equal resources', async t => {
  const f = isolationFixture(t);
  f.context.run = 'ended';
  f.fence.descendants.set('request', 'stopped');
  const claim = f.request.target.claim;
  const ws = f.map.workspaces.ws;
  for (const replacement of [undefined, { ...ws, revision: 5 }, { ...ws, shared: [] }, { ...ws, directory: f.tree.other }]) {
    if (replacement) f.map.workspaces.ws = replacement;
    else delete f.map.workspaces.ws;
    assert.equal(f.inventory.inventory(claim), 'complete', 'a generic inventory still finds the alias');
    assert.equal(f.ledger.release(claim, 'terminal').reason, 'inventory');
    assert.deepEqual(await f.preflight(), denied('workspace'));
  }
  f.map.workspaces.ws = ws;
  f.dsh.workspaceRegistry.get('ws').sessionIds = [];
  assert.equal(f.ledger.release(claim, 'terminal').reason, 'inventory');
  assert.equal(f.ledger.active().length, 1);
});

test('S6 same path with a replaced directory loses physical identity', async t => {
  const f = isolationFixture(t);
  const parked = join(f.tree.root, 'parked');
  renameSync(f.tree.wt1, parked);
  mkdirSync(f.tree.wt1);
  assert.deepEqual(await f.preflight(), denied('claim'));
  assert.equal(f.ledger.release(f.request.target.claim, 'terminal').reason, 'storage');
  assert.equal(f.ledger.conflicts([{ kind: 'directory', path: f.tree.wt1 }]).state, 'unknown');
});

test('S6 original claim survives reopen and incomplete termination evidence, release exactly once', t => {
  const f = isolationFixture(t);
  const ledger = f.reopen();
  const claim = f.request.target.claim;
  const original = f.context.original;
  f.context.run = 'ended';
  f.fence.descendants.set('request', 'stopped');
  for (const missing of [undefined, { ...original, commandId: undefined }, { ...original, claim: { ...claim, ownerRunId: 'other' } }]) {
    f.context.original = missing;
    assert.equal(ledger.release(claim, 'terminal').reason, 'inventory');
  }
  f.context.original = original;
  for (const [run, descendants] of [['unknown', 'stopped'], ['running', 'stopped'], ['ended', 'unknown'], ['ended', 'running']]) {
    f.context.run = run;
    f.fence.descendants.set('request', descendants);
    assert.equal(ledger.release(claim, 'terminal').reason, 'ownerRun');
  }
  f.fence.descendants.set('request', 'stopped');
  f.context.worktree = 'unknown';
  assert.equal(ledger.release(claim, 'terminal').reason, 'worktree');
  f.context.worktree = 'clean';
  for (const key of ['externalWriters', 'directDsh', 'residual']) {
    f.fence[key] = 'unknown';
    assert.equal(ledger.release(claim, 'terminal').reason, key);
    f.fence[key] = 'idle';
  }
  assert.deepEqual(ledger.active(), [claim]);
  assert.equal(ledger.release(claim, 'terminal').state, 'released');
  assert.equal(ledger.release(claim, 'terminal').reason, 'identity');
  assert.deepEqual(ledger.active(), []);
});

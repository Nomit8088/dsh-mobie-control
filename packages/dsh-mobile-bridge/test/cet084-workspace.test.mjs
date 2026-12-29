import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { WORKSPACE_MANAGEMENT_METHODS } from '@dsh-mobile/protocol';
import { Bridge } from '../src/bridge.ts';
import { WorkspaceService } from '../src/workspaces.ts';
import { fixture, ticket, target } from './fixtures/checked-workspace.mjs';

const commit = 'workspace/archive/commit';
const status = 'workspace/archive/status';
const get = 'workspace/management/get';
const registration = 'workspace/operation/status';

test('RC1 exposes the full indexed read path but has no conditional write or complete membership proof', async t => {
  const f = fixture(t, 126);
  delete f.controller.checkedManagementV1;
  f.host.waterfall = async (name, { sessionId }) => {
    assert.equal(name, 'workspace/session-activity');
    return sessionId === 's125' ? [{ kind: 'job' }] : [];
  };
  f.host.get('sessions').set('s123', { readonlyView: () => ({ getState: () => ({ value: { created: [{}] } }) }) });
  f.pending.add('s124');
  const info = await f.rpc(get);
  assert.deepEqual(info.actions, { reorder: false, rename: false, remove: false, preview: true, archive: false });
  assert.deepEqual(info.removeImpact.total, 126);
  const plan = await f.plan();
  assert.equal(plan.complete, false);
  assert.equal(plan.eligible, 0);
  assert.equal(plan.previewId, undefined);
  assert.deepEqual(plan.skippedByReason, { active: 1, pending: 1, worktree: 1, unknown: 123 });
  for (const method of ['workspace/reorder', 'workspace/rename/checked', 'workspace/remove/checked', commit]) {
    await assert.rejects(f.rpc(method, {}), { code: 'protocol/unsupported-capability' });
  }
});

test('new methods require current exclusive owner, negotiated capability, visibility and a publication fence', async t => {
  const f = fixture(t);
  const bridge = new Bridge(f.host, { dataDir: f.dir, platformId: 'p' });
  const principal = { accountId: 'a', bindingId: 'b', hostId: 'h', deviceId: 'd', registrationId: 'r',
    loginSessionId: 'l', authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 } };
  const context = { mode: 'exclusive', principal, actions: ['session.read', 'session.create'] };
  const policy = { mode: 'exclusive', fixedOwnerDomainId: 'domain', exclusiveOwnerAccountId: 'a' };
  bridge.workspaces = new WorkspaceService(f.registry, f.controller);
  bridge.store = { current: {} };
  bridge.pending = { botSnapshot: () => ({ items: [] }) };
  bridge.controls = {};
  bridge.platformPlane = { authority: { effectivePolicy: () => policy }, time: () => ({ now: 123, trusted: true }),
    admission: { recheckConnection: () => ({ admit: true }) },
    sessions: { listRevision: () => 'v1', versionFor: (_, id) => id === 's0' ? '1' : null } };
  t.after(() => bridge.workspaceManagement?.close());
  const caps = () => bridge.platformCapabilities(false, context);
  const connection = { platformPrincipal: principal, platformContext: context, platformAuthorization: { mode: 'exclusive', principal },
    capturePublicationGuard: () => f.scope.authorize, negotiatedCapabilities: caps() };
  const rpc = (method, args = target) => bridge.handleRequest(connection, { t: 'req', method, id: 'test', args });
  for (const method of WORKSPACE_MANAGEMENT_METHODS) {
    assert.ok(caps().includes(method));
    assert.ok(!bridge.capabilities().includes(method));
    assert.ok(!bridge.platformCapabilities(true, context).includes(method));
    assert.ok(!bridge.platformCapabilities(false, { ...context, actions: ['session.read'] }).includes(method));
  }
  const info = await rpc(get);
  assert.equal(info.ok, true, JSON.stringify(info.error));
  assert.equal(info.value.removeImpact.total, 1);
  assert.equal(info.value.removeImpact.complete, false);
  assert.equal(info.value.actions.remove, false);
  assert.equal(info.value.actions.archive, false);
  assert.equal(JSON.stringify(info).includes('s1'), false);
  const guardedRead = { t: 'req', id: 'read', method: get, args: target };
  assert.ok((await bridge.handleRequest(connection, guardedRead)).ok);
  bridge.platformPlane.sessions.listRevision = () => 'v2';
  assert.throws(bridge.responseFences.get(guardedRead), { code: 'session/not-found' });
  assert.equal((await rpc(commit, { ...target, sessionIds: ['s0'], stopActivity: true })).error.code, 'protocol/args-invalid');
  assert.equal((await rpc('workspace/remove/checked', { ...target, revision: info.value.revision, operationId: 'one' })).error.code, 'revision/conflict');
  connection.negotiatedCapabilities = [get, 'workspace/list'];
  assert.equal((await rpc(get)).error.code, 'protocol/unsupported-capability');
  connection.platformAuthorization.mode = 'shared';
  assert.equal((await rpc(get)).error.code, 'protocol/unknown-method');
  connection.platformAuthorization.mode = 'exclusive';
  connection.negotiatedCapabilities = caps();
  delete f.controller.checkedManagementV1;
  assert.deepEqual((await rpc('host/info', {})).value.caps.filter(cap => WORKSPACE_MANAGEMENT_METHODS.includes(cap)),
    [get, registration, 'workspace/archive/preview', status]);
  assert.equal((await rpc(commit, {})).error.code, 'protocol/unsupported-capability');
  policy.exclusiveOwnerAccountId = 'other';
  assert.ok(!caps().includes(get));
  assert.equal((await rpc(get)).ok, false);
  assert.deepEqual(f.writes, []);
});

test('checked registration changes detect races in the host queue and return only the original durable result', async t => {
  const f = fixture(t);
  const initial = await f.rpc(get);
  const order = { ...target, orderRevision: initial.orderRevision, operationId: 'ordered' };
  const result = await f.rpc('workspace/reorder', order);
  assert.deepEqual(result.workspaceIds, ['another', 'last', 'example']);
  f.restart();
  assert.deepEqual(await f.rpc('workspace/reorder', order), result);
  await assert.rejects(f.rpc('workspace/reorder', { ...order, beforeWorkspaceId: 'last' }), { code: 'operation/conflict' });
  await assert.rejects(f.rpc('workspace/reorder', { ...order, operationId: 'stale' }), { code: 'revision/conflict' });
  await f.rpc('workspace/reorder', { ...target, orderRevision: result.orderRevision, beforeWorkspaceId: 'another', operationId: 'first' });
  assert.equal(f.rows[0].id, 'example');
  const rename = { ...target, operationId: 'rename', title: '新名称', revision: initial.revision };
  f.checked.before = () => { f.workspace.title = '桌面已改名'; };
  await assert.rejects(f.rpc('workspace/rename/checked', rename), { code: 'revision/conflict' });
  assert.equal(f.workspace.title, '桌面已改名');
  f.checked.before = undefined;
  f.checked.lost = new Set(['rename']);
  await assert.rejects(f.rpc('workspace/rename/checked', { ...rename, operationId: 'lost', revision: (await f.rpc(get)).revision }), { code: 'operation/unknown' });
  assert.equal((await f.rpc(get)).actions.remove, false);
  f.restart();
  const query = { ...target, operationId: 'lost' };
  await assert.rejects(f.rpc(registration, query, { ...f.scope, owner: 'other' }), { code: 'operation/unknown' });
  assert.equal((await f.rpc(registration, query)).state, 'completed');
  assert.equal(f.workspace.title, '新名称');
  assert.equal(f.rows[1].title, '官网改版');
  const file = join(f.dir, 'untouched');
  writeFileSync(file, 'persistent history');
  const remove = { ...target, revision: (await f.rpc(get)).revision, operationId: 'remove' };
  f.pending.add('s1');
  await assert.rejects(f.rpc('workspace/remove/checked', remove), { code: 'revision/conflict' });
  f.pending.clear();
  assert.equal((await f.rpc('workspace/remove/checked', remove)).removed, true);
  assert.equal((await f.rpc(registration, { ...target, operationId: 'remove' })).removed, true);
  assert.equal(f.registry.get('example'), undefined);
  assert.equal(readFileSync(file, 'utf8'), 'persistent history');
  assert.deepEqual(f.sessions, ['s0', 's1']);
  assert.deepEqual(f.writes.map(change => change.action), ['reorder', 'reorder', 'rename', 'remove']);
  assert.equal(f.reads.length, 1);
});

test('126 unarchived sessions, pinned opt-in, partial receipt and restart only query the original lost write', async t => {
  const f = fixture(t, 127);
  f.registry.archivedSessionIds.push('s126');
  f.facts.set('s0', { active: true, worktree: true });
  f.pending.add('s1');
  for (let i = 2; i < 4; i++) f.facts.set(`s${i}`, { worktree: true });
  for (let i = 4; i < 16; i++) f.facts.set(`s${i}`, { unknown: true });
  f.registry.pinnedSessionIds.push('s0', 's1', 's16');
  const plan = await f.plan();
  assert.equal(plan.unarchived, 126);
  assert.equal(plan.eligible, 109);
  assert.deepEqual(plan.skippedByReason, { active: 1, pending: 1, worktree: 2, unknown: 12, pinned: 1 });
  assert.equal((await f.plan(true)).eligible, 110);
  const args = ticket(plan);
  await assert.rejects(f.rpc(commit, { ...args, includePinned: true }), { code: 'revision/conflict' });
  await assert.rejects(f.rpc(commit, args, { ...f.scope, owner: 'other' }), { code: 'revision/conflict' });
  f.checked.fail = new Set(['s21', 's125']);
  f.checked.lost = new Set(['s120']);
  const result = await f.rpc(commit, args);
  assert.equal(result.state, 'needs_check');
  assert.deepEqual(result.counts, { archived: 106, skipped: 17, failed: 2, unknown: 1, remaining: 0 });
  assert.equal(f.writes.length, 109);
  assert.equal((await f.rpc(commit, args)).counts.unknown, 1);
  assert.equal(f.reads.length, 0);
  assert.equal((await f.plan()).previewId, undefined);
  f.restart();
  const query = { ...target, operationId: 'batch', limit: 50 };
  await assert.rejects(f.rpc(status, { ...query, workspaceId: 'another' }), { code: 'operation/unknown' });
  await assert.rejects(f.rpc(status, query, { ...f.scope, canRead: id => id !== 's125' }), { code: 'permission/denied' });
  assert.equal(f.reads.length, 0);
  let page = await f.rpc(status, query);
  assert.equal(page.state, 'partial');
  assert.deepEqual(page.counts, { archived: 107, skipped: 17, failed: 2, unknown: 0, remaining: 0 });
  const all = [...page.items];
  while (page.nextCursor) {
    page = await f.rpc(status, { ...query, cursor: page.nextCursor });
    all.push(...page.items);
  }
  assert.deepEqual(all.map(row => row.sessionId), f.sessions.slice(0, 126));
  assert.equal(f.writes.length, 109);
  assert.deepEqual(f.reads, [f.writes.find(change => change.sessionId === 's120').requestId]);
  assert.ok(f.writes.every(change => !('stopActivity' in change)));
  assert.deepEqual(f.registry.pinnedSessionIds, ['s0', 's1', 's16']);
  await assert.rejects(f.rpc(status, { ...query, cursor: 'wrong' }), { code: 'protocol/args-invalid' });
  f.checked.fail.clear();
  assert.equal((await f.rpc(commit, ticket(await f.plan(true), 'retry'))).counts.archived, 3);
  assert.deepEqual(f.registry.pinnedSessionIds, ['s0', 's1']);
  assert.equal((await f.plan()).previewId, undefined);
});

test('simultaneous duplicate, conflicting operation and disabled writes cannot re-enter the host', async t => {
  const f = fixture(t);
  const { promise, resolve } = Promise.withResolvers();
  f.checked.before = () => promise;
  const args = ticket(await f.plan());
  const accepted = f.rpc(commit, args);
  const duplicate = await f.rpc(commit, args);
  assert.equal(duplicate.state, 'running');
  assert.deepEqual(duplicate.counts, { archived: 0, skipped: 0, failed: 0, unknown: 1, remaining: 1 });
  await assert.rejects(f.rpc(commit, { ...args, includePinned: true }), { code: 'operation/conflict' });
  assert.equal((await f.plan()).previewId, undefined);
  resolve();
  assert.equal((await accepted).state, 'completed');
  f.checked.actions = [];
  f.restart();
  await assert.rejects(f.rpc(commit, args), { code: 'protocol/unsupported-capability' });
  assert.equal((await f.rpc(status, { ...target, operationId: args.operationId })).state, 'completed');
  assert.equal(f.writes.length, 2);
});

test('lost receipt from the wrong command remains unknown even when the registry now matches', async t => {
  const f = fixture(t, 1);
  f.checked.lost = new Set(['s0']);
  const query = { ...target, operationId: 'batch' };
  assert.equal((await f.rpc(commit, ticket(await f.plan()))).counts.unknown, 1);
  f.checked.status = async () => ({ requestId: 'wrong-id', state: 'committed' });
  f.restart();
  assert.equal((await f.rpc(status, query)).state, 'needs_check');
  f.checked.status = async requestId => {
    f.controller.checkedManagementV1 = { ...f.checked };
    return { requestId, state: 'committed' };
  };
  assert.equal((await f.rpc(status, query)).state, 'needs_check');
  assert.equal((await f.rpc(get)).actions.remove, false);
  assert.equal(f.writes.length, 1);
});

test('a committed archive receipt still requires matching archived and unpinned evidence after restart', async t => {
  const f = fixture(t, 2);
  f.checked.after = ({ sessionId }) => {
    if (sessionId === 's0') f.registry.archivedSessionIds.length = 0;
    else f.registry.pinnedSessionIds.push(sessionId);
  };
  const args = ticket(await f.plan());
  const query = { ...target, operationId: args.operationId };
  assert.equal((await f.rpc(commit, args)).counts.unknown, 2);
  f.restart();
  const unresolved = await f.rpc(status, query);
  assert.equal(unresolved.state, 'needs_check');
  assert.deepEqual(unresolved.counts, { archived: 0, skipped: 0, failed: 0, unknown: 2, remaining: 0 });
  assert.equal((await f.rpc(get)).actions.remove, false);
  f.registry.archivedSessionIds.push('s0');
  assert.equal((await f.rpc(status, query)).counts.unknown, 1);
  f.registry.pinnedSessionIds.length = 0;
  assert.equal((await f.rpc(status, query)).state, 'completed');
  assert.equal(f.writes.length, 2);
  const [first, second] = f.writes.map(row => row.requestId);
  assert.deepEqual(f.reads, [first, second, first, second, second]);
});

test('a replacement management provider cannot inherit an old preview or the rest of a running batch', async t => {
  const f = fixture(t, 3);
  const stale = ticket(await f.plan());
  f.controller.checkedManagementV1 = { ...f.checked };
  await assert.rejects(f.rpc(commit, stale), { code: 'revision/conflict' });
  assert.equal(f.writes.length, 0);
  const args = ticket(await f.plan(), 'fresh');
  f.checked.after = () => { f.controller.checkedManagementV1 = { ...f.checked }; };
  const result = await f.rpc(commit, args);
  assert.equal(result.state, 'partial');
  assert.deepEqual(result.counts, { archived: 1, skipped: 0, failed: 0, unknown: 0, remaining: 2 });
  assert.deepEqual(f.writes.map(row => row.sessionId), ['s0']);
  f.restart();
  assert.deepEqual(await f.rpc(status, { ...target, operationId: 'fresh' }), result);
  assert.equal(f.writes.length, 1);
});

test('registry replacement invalidates the preview, while new Cordis trace wrappers keep the original service', async t => {
  const f = fixture(t, 1);
  const get = f.host.get;
  let registry = f.registry;
  f.host.get = name => name === 'workspaceRegistry' ? new Proxy(registry, {
    get: (object, key) => key === Symbol.for('cordis.original') ? object : Reflect.get(object, key),
  }) : get(name);
  const args = ticket(await f.plan());
  registry = { ...f.registry };
  await assert.rejects(f.rpc(commit, args), { code: 'revision/conflict' });
  assert.deepEqual(f.writes, []);
  assert.equal((await f.rpc(commit, ticket(await f.plan(), 'renewed'))).state, 'completed');
  assert.equal(f.writes.length, 1);
});

test('expired or changed previews never execute, individual host checks can only shrink the admitted plan', async t => {
  const f = fixture(t, 8);
  const prior = ticket(await f.plan());
  f.sessions.push('s8');
  await assert.rejects(f.rpc(commit, prior), { code: 'revision/conflict' });
  const stale = ticket(await f.plan());
  f.scope.time += 60_000;
  await assert.rejects(f.rpc(commit, stale), { code: 'revision/conflict' });
  const forgotten = ticket(await f.plan());
  f.restart();
  await assert.rejects(f.rpc(commit, forgotten), { code: 'revision/conflict' });
  const plan = await f.plan();
  f.checked.before = ({ sessionId }) => {
    if (sessionId === 's1') f.facts.set(sessionId, { active: true });
    if (sessionId === 's2') f.pending.add(sessionId);
    if (sessionId === 's3') f.registry.pinnedSessionIds.push(sessionId);
    if (sessionId === 's4') f.facts.set(sessionId, { worktree: true });
    if (sessionId === 's5') f.facts.set(sessionId, { unknown: true });
    if (sessionId === 's6') f.facts.set(sessionId, { revision: 'r2' });
    if (sessionId === 's7') f.rows[1].sessionIds.push(f.sessions.splice(f.sessions.indexOf(sessionId), 1)[0]);
  };
  const result = await f.rpc(commit, ticket(plan));
  assert.equal(result.state, 'partial');
  assert.equal(result.counts.skipped, 7);
  assert.deepEqual(f.registry.archivedSessionIds, ['s0', 's8']);
});

test('revocation stops subsequent writes, preserves unstarted members and sends no records to a new identity', async t => {
  const f = fixture(t, 4);
  f.checked.after = () => { f.scope.revoked = true; };
  await assert.rejects(f.rpc(commit, ticket(await f.plan())), { code: 'permission/denied' });
  assert.equal(f.writes.length, 1);
  f.restart();
  const query = { ...target, operationId: 'batch' };
  await assert.rejects(f.rpc(status, query, { ...f.scope, owner: 'new', authorize() {} }), { code: 'operation/unknown' });
  f.scope.revoked = false;
  const result = await f.rpc(status, query);
  assert.deepEqual(result.counts, { archived: 1, remaining: 3, skipped: 0, failed: 0, unknown: 0 });
  assert.equal(f.writes.length, 1);
});

test('installed RC1 registry queues order changes and accepts no precondition', {
  skip: !process.env.DSH_INSTALL_DIR && 'requires an installed RC1 CLI',
}, async () => {
  const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const { WorkspaceRegistry } = await import(load.resolve('@deepseek-ai/dsh-workspace'));
  const { WorkspaceController } = await import(load.resolve('@deepseek-ai/dsh-api-workspace-controller'));
  assert.equal(WorkspaceController.prototype.checkedManagementV1, undefined);
  // Only this throwaway in-memory registry is passed to the installed package. No profile, filesystem or controller instance.
  const registry = Object.create(WorkspaceRegistry.prototype);
  registry.state = { workspaceIds: ['a', 'b', 'c'] };
  registry.operationTail = Promise.resolve();
  registry.recoverPendingMutation = async () => {};
  registry.setState = async state => { registry.state = state; };
  const desktop = registry.insertBefore('c', 'a');
  assert.deepEqual(registry.state.workspaceIds, ['a', 'b', 'c']);
  const phone = registry.insertBefore('b', 'a');
  assert.deepEqual(await desktop, ['c', 'a', 'b']);
  assert.deepEqual(await phone, ['c', 'b', 'a']);
});

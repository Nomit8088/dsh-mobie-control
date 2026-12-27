import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WorkspaceService } from '../src/workspaces.ts';
import * as environments from '../src/workspace-environment.ts';

function fixture(t) {
  const tmp = resolve('.tmp');
  mkdirSync(tmp, { recursive: true });
  const dir = realpathSync.native(mkdtempSync(join(tmp, 'cet076-environment-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'project');
  mkdirSync(path);
  const workspaces = ['a', 'b'].map(id => ({ id, defaultEnvironmentId: `e-${id}`, title: 'Project', sessionIds: [`s-${id}`] }));
  const envs = new Map(workspaces.map(({ defaultEnvironmentId: id }) => [id, { id, resources: [{ kind: 'dir', path }] }]));
  const registry = {
    list: () => workspaces, get: id => workspaces.find(w => w.id === id), archivedSessionIds: [],
    resolveBySession: id => workspaces.find(w => w.sessionIds.includes(id)),
    environments: { get: id => envs.get(id), mainDirectory: id => envs.get(id).resources[0].path },
  };
  const calls = [];
  const controller = {
    create: async ({ path }) => {
      calls.push(path);
      const w = workspaces.find(w => registry.environments.mainDirectory(w.defaultEnvironmentId) === path);
      return { workspace: { workspaceId: w.id, path, title: w.title } };
    },
    rename: async ({ workspaceId, title }) => {
      registry.get(workspaceId).title = title;
      return { workspace: { workspaceId, path, title } };
    },
    delete: async ({ workspaceId }) => {
      const index = workspaces.findIndex(w => w.id === workspaceId);
      envs.delete(workspaces.splice(index, 1)[0].defaultEnvironmentId);
      return { deleted: true };
    },
  };
  const values = { environment: null, workingDirectory: path, workingDirectoryHost: null };
  const meta = { seq: 2, error: false, registered: true };
  const data = { getState: key => Object.hasOwn(values, key) ? { value: values[key], meta } : undefined };
  const session = { id: 's-b', header: { id: 's-b', cwd: path }, seq: 3, readonlyView: () => data };
  const policy = { workspaceRoot: path };
  const services = {
    sessions: { get: id => id === session.id ? session : undefined },
    sandboxPolicy: { resolve: ({ session }) => ({ ...policy, sessionId: session?.id }) },
  };
  const host = { get: key => services[key] };
  const service = new WorkspaceService(registry, controller, { host, defaultWorkspacePath: path });
  const current = () => service.localSessionEnvironment(session.id, session);
  return { path, registry, workspaces, envs, calls, controller, service, current, session, values, meta, policy, services, data, host };
}

test('same-name, same-directory workspaces are grouped by current registry ownership only', async t => {
  const { path, registry, calls, service } = fixture(t);
  const rows = [{ sessionId: 's-b', workspaceId: 'a', running: true }, { sessionId: 'stray', cwd: path }];
  assert.deepEqual(service.list(rows).items.map(w => [w.workspaceId, w.path, w.sessionCount]), [['a', path, 0], ['b', path, 1]]);
  assert.deepEqual(service.list(rows, id => id === 's-b').items.map(w => w.path), ['', path]);
  assert.equal(service.workspaceIdFor('stray'), undefined);
  assert.equal(service.list(rows).defaultWorkspaceId, undefined);
  await assert.rejects(service.resolveDefault(), { code: 'workspace/default-unavailable' });
  await assert.rejects(service.create({ path }), { code: 'workspace/invalid-path' });
  assert.throws(() => service.idForRegisteredPath(path), { code: 'workspace/not-found' });
  assert.deepEqual(calls, []);
  await service.rename({ workspaceId: 'a', title: 'Same' });
  await service.rename({ workspaceId: 'b', title: 'Same' });
  assert.equal(service.workspaceIdFor('s-b'), 'b');
  await service.remove({ workspaceId: 'a' });
  assert.equal(service.workspaceIdFor('s-a'), undefined);
  assert.equal(await service.resolveDefault(), 'b');
  registry.resolveBySession = () => undefined;
  assert.equal(service.ownershipIndex().has('s-b'), false);
  assert.equal(service.list(rows, () => true).items[0].path, '');
});

test('multi-root workspaces display the main directory but cannot authorize a single-root operation', async t => {
  const { path, envs, current, service } = fixture(t);
  await service.remove({ workspaceId: 'a' });
  envs.get('e-b').resources.push({ kind: 'dir', path: resolve(path, '..') });
  assert.equal(service.list([]).items[0].path, path);
  assert.equal(service.list([]).defaultWorkspaceId, undefined);
  assert.equal(service.localWorkspaceEnvironment('b'), undefined);
  assert.equal(service.pathFor('b'), undefined);
  assert.equal(current(), undefined);
  await assert.rejects(service.resolveDefault(), { code: 'workspace/default-unavailable' });
});

test('environment evidence covers initial membership, retained ID and physical identity', t => {
  const { service, current, path, values, envs, workspaces } = fixture(t);
  const initial = current();
  assert.deepEqual(initial, service.localWorkspaceEnvironment('b'));
  assert.equal(initial.path, path);
  assert.equal(initial.hostId, 'local');
  assert.equal(initial.workspaceId, 'b');
  assert.equal(initial.environmentId, 'e-b');
  assert.notEqual(initial.identity, service.localWorkspaceEnvironment('a').identity);
  values.environment = { id: 'e-b' };
  assert.equal(current().identity, initial.identity);
  values.environment = { id: 'e-a' };
  assert.equal(current(), undefined);
  values.environment = { id: 'e-b' };
  workspaces[1].defaultEnvironmentId = 'e-new';
  envs.set('e-new', { ...envs.get('e-b'), id: 'e-new' });
  assert.equal(current(), undefined);
  values.environment = null;
  const changed = current();
  assert.notEqual(changed.identity, initial.identity);
  renameSync(path, `${path}-old`);
  mkdirSync(path);
  assert.notEqual(current().identity, changed.identity);
  renameSync(path, `${path}-new`);
  symlinkSync(`${path}-old`, path, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(current(), undefined);
  assert.equal(service.localWorkspaceEnvironment('b'), undefined);
});

test('ungrouped local session stays independent of workspaces sharing its cwd', t => {
  const { session, current, values, path } = fixture(t);
  session.id = session.header.id = 'stray';
  assert.equal(current().path, path);
  assert.equal(current().workspaceId, undefined);
  assert.equal(current().environmentId, undefined);
  values.environment = { id: 'e-b' };
  assert.equal(current(), undefined);
  values.environment = null;
  session.header.origin = 'subagent';
  assert.equal(current(), undefined);
});

test('missing or stale projections and unverified hosts cannot authorize execution', t => {
  const { path, values, session, service, meta, current, services, policy } = fixture(t);
  assert.ok(current());
  assert.equal(service.localSessionEnvironment('s-a', session), undefined);
  for (const key of ['environment', 'workingDirectory', 'workingDirectoryHost']) {
    const original = values[key];
    delete values[key];
    assert.equal(current(), undefined, key);
    values[key] = original;
  }
  for (const [key, invalid] of [['seq', 1], ['registered', false], ['error', true]]) {
    const original = meta[key];
    meta[key] = invalid;
    assert.equal(current(), undefined, key);
    meta[key] = original;
  }
  values.workingDirectoryHost = { id: 'remote', cwd: path };
  assert.equal(current(), undefined);
  values.workingDirectoryHost = null;
  values.workingDirectory = resolve(path, '..');
  assert.equal(current(), undefined);
  values.workingDirectory = path;
  services.execHostPolicy = { allowedHosts: () => [{ kind: 'local' }], currentHost: () => ({ kind: 'local' }) };
  values.execHostPolicy = { allowed: null, cwds: {} };
  assert.ok(current());
  values.execHostPolicy.allowed = [{ kind: 'local' }, { kind: 'exec-host', id: 'remote', cwd: path }];
  assert.equal(current(), undefined);
  values.execHostPolicy.allowed = null;
  policy.additionalWritableRoots = [resolve(path, '..')];
  assert.equal(current(), undefined);
  delete policy.additionalWritableRoots;
  policy.workspaceRoot = resolve(path, '..');
  assert.equal(current(), undefined);
  delete services.sandboxPolicy;
  assert.equal(current(), undefined);
});

test('observations at a fixed cursor use the host-only state and current sandbox grants', t => {
  const { session, data, service, current, services, policy, path } = fixture(t);
  const observation = { source: 'live', header: session.header, cursor: 2, data };
  const read = () => service.localSessionEnvironment(session.id, observation);
  assert.equal(read().identity, current().identity);
  observation.cursor--;
  assert.equal(read(), undefined);
  observation.cursor++;
  policy.additionalWritableRoots = [resolve(path, '..')];
  assert.equal(read(), undefined);
  services.sessions.get = () => undefined;
  observation.source = 'prepared';
  assert.equal(read(), undefined);
  delete policy.additionalWritableRoots;
  assert.equal(read().path, path);
});

test('captureSessionEnvironment leases one cut and disposes it on success and refusal', async t => {
  const { session, data, service, current, services, values } = fixture(t);
  let disposed = 0;
  services.sessionQuery = { async observeSession(id, options) {
    assert.equal(id, session.id);
    assert.equal(options.projectionMode, 'none');
    assert.ok(options.signal instanceof AbortSignal);
    return { source: 'live', header: session.header, cursor: 2, data, [Symbol.dispose]() { disposed++; } };
  } };
  assert.deepEqual(await service.captureSessionEnvironment(session.id), current());
  values.workingDirectoryHost = { id: 'remote', cwd: session.header.cwd };
  await assert.rejects(service.captureSessionEnvironment(session.id), { code: 'permission/denied' });
  assert.equal(disposed, 2);
  delete services.sessionQuery;
  await assert.rejects(service.captureSessionEnvironment(session.id), { code: 'permission/denied' });
});

test('publication checks re-read live state and fence cold registry changes after disposal', async t => {
  const { session, data, service, services, values, envs, path } = fixture(t);
  let live = false;
  services.sessions.get = () => live ? session : undefined;
  services.sessionQuery = { async observeSession() {
    return { source: 'prepared', header: session.header, cursor: 2, data, [Symbol.dispose]() { this.data = undefined; } };
  } };
  const snapshot = await service.captureSessionEnvironment(session.id);
  assert.equal(service.environmentCurrent(session.id, snapshot), true);
  assert.equal(service.environmentCurrent('s-a', snapshot), false);
  live = true;
  assert.equal(service.environmentCurrent(session.id, snapshot), true);
  values.workingDirectoryHost = { id: 'remote', cwd: path };
  assert.equal(service.environmentCurrent(session.id, snapshot), false);
  live = false;
  envs.get('e-b').resources.push({ kind: 'dir', path: resolve(path, '..') });
  assert.equal(service.environmentCurrent(session.id, snapshot), false);
});

test('no stale ID cache or ambiguous receipt can choose a default workspace after a registry change', async t => {
  const { service, workspaces, envs, path, controller } = fixture(t);
  const detached = workspaces.splice(0);
  controller.create = async () => {
    workspaces.push(detached[0]);
    return { workspace: { workspaceId: 'a', path } };
  };
  assert.equal(await service.resolveDefault(), 'a');
  workspaces.push(detached[1]);
  await assert.rejects(service.resolveDefault(), { code: 'workspace/default-unavailable' });
  workspaces.pop();
  envs.get('e-a').resources[0].path = resolve(path, '..');
  assert.equal(service.list([]).defaultWorkspaceId, undefined);
  controller.create = async () => ({ workspace: { workspaceId: 'a', path } });
  await assert.rejects(service.resolveDefault(), { code: 'workspace/default-unavailable' });
  controller.create = async () => {
    envs.get('e-a').resources[0].path = path;
    workspaces.push(detached[1]);
    return { workspace: { workspaceId: 'a', path } };
  };
  await assert.rejects(service.resolveDefault(), { code: 'workspace/default-unavailable' });
});

test('registration refuses a directory replaced before the controller returns', async t => {
  const { service, path, controller, workspaces } = fixture(t);
  const [original] = workspaces.splice(0);
  controller.create = async () => {
    renameSync(path, `${path}-original`);
    mkdirSync(path);
    workspaces.push(original);
    return { workspace: { workspaceId: original.id, path } };
  };
  await assert.rejects(service.resolveDefault(), { code: 'workspace/default-unavailable' });
});

test('a change to the saved environment invalidates an operation even after its directory list is restored', t => {
  const { envs, current, workspaces } = fixture(t);
  const env = envs.get('e-b');
  env.updatedAt = '2026-12-10T20:34:04.000Z';
  const before = current().identity;
  workspaces[1].title = 'Renamed';
  assert.equal(current().identity, before);
  env.updatedAt = '2026-12-10T20:35:10.000Z';
  assert.notEqual(current().identity, before);
});

test('a live policy with another allowed machine or another current host is refused', t => {
  const { services, values, current, path } = fixture(t);
  values.execHostPolicy = { allowed: null, cwds: {} };
  const remote = { kind: 'exec-host', id: 'other', cwd: path };
  const local = { kind: 'local' };
  services.execHostPolicy = { allowedHosts: () => [remote], currentHost: () => local };
  assert.equal(current(), undefined);
  services.execHostPolicy = { allowedHosts: () => [local], currentHost: () => remote };
  assert.equal(current(), undefined);
});

test('the configured default creates a missing directory only when enabled and never via a linked parent', async t => {
  const { path, registry, controller, workspaces, envs } = fixture(t);
  const directory = join(path, 'nested', 'created');
  const service = (target, ensureDefaultWorkspace) => new WorkspaceService(registry, controller, { defaultWorkspacePath: target, ensureDefaultWorkspace });
  controller.create = async ({ path }) => {
    workspaces.push({ id: 'added', defaultEnvironmentId: 'e-added', sessionIds: [] });
    envs.set('e-added', { id: 'e-added', resources: [{ kind: 'dir', path }] });
    return { workspace: { workspaceId: 'added', path } };
  };
  await assert.rejects(service(directory, false).resolveDefault(), { code: 'workspace/default-unavailable' });
  assert.equal(existsSync(directory), false);
  assert.equal(await service(directory, true).resolveDefault(), 'added');
  assert.equal(existsSync(directory), true);
  const alias = `${path}-alias`;
  symlinkSync(path, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(service(join(alias, 'untrusted'), true).resolveDefault(), { code: 'workspace/default-unavailable' });
  assert.equal(existsSync(join(path, 'untrusted')), false);
});

test('a registry with the former path-only shape exposes no workspace capability', () => {
  const service = new WorkspaceService({ list: () => [{ id: 'old', path: 'ignored' }], get() {}, archivedSessionIds: [] });
  assert.equal(service.available, false);
  assert.equal(service.managementAvailable, false);
  assert.equal(service.workspaceIdFor('session'), undefined);
  assert.throws(() => service.list([]), { code: 'workspace/unavailable' });
});

test('invalid defaults reject before creating a directory, even with automatic creation enabled', async t => {
  const { path, registry, envs, controller } = fixture(t);
  const missing = join(path, 'missing');
  const options = { defaultWorkspacePath: missing, ensureDefaultWorkspace: true };
  const noController = new WorkspaceService(registry, undefined, options);
  await assert.rejects(noController.resolveDefault(), { code: 'workspace/default-unavailable' });
  assert.equal(existsSync(missing), false);
  envs.get('e-a').resources.unshift({ kind: 'dir', path: missing });
  const multi = new WorkspaceService(registry, controller, options);
  await assert.rejects(multi.resolveDefault(), { code: 'workspace/default-unavailable' });
  assert.equal(existsSync(missing), false);
});

test('a detached live Session cannot prove the execution policy of its replacement', t => {
  const { session, current, services } = fixture(t);
  assert.ok(current());
  services.sessions.get = () => ({ ...session });
  assert.equal(current(), undefined);
});

test('a captured live scope ends when the holder is replaced under the same Session ID', async t => {
  const { session, data, service, services } = fixture(t);
  services.sessionQuery = { async observeSession() {
    return { source: 'live', header: session.header, cursor: 2, data, [Symbol.dispose]() {} };
  } };
  const previous = await service.captureSessionEnvironment(session.id);
  const replacement = { ...session };
  services.sessions.get = () => replacement;
  assert.equal(service.environmentCurrent(session.id, previous), false);
});

test('an inconsistent membership account cannot authorize a shared directory', t => {
  const { workspaces, current, registry } = fixture(t);
  assert.ok(current());
  workspaces[0].sessionIds.push('s-b');
  assert.equal(current(), undefined);
  workspaces[0].sessionIds.pop();
  registry.resolveBySession = () => undefined;
  assert.equal(current(), undefined);
});

test('authorized subagent sends check every parent link and recheck the actual target after activation', async t => {
  const { session, registry, host, services, values, path, service } = fixture(t);
  const family = new Map([[session.id, session]]);
  const child = (id, parentSession) => {
    const states = { ...values, environment: { id: 'e-b' } };
    const data = { getState: key => Object.hasOwn(states, key) ? { value: states[key], meta: { seq: 2, registered: true, error: false } } : undefined };
    const member = { id, header: { id, parentSession, origin: 'subagent', cwd: path }, seq: 3, readonlyView: () => data, states };
    family.set(id, member);
    return member;
  };
  const first = child('child', session.id);
  const target = child('target', first.id);
  const live = new Set([session.id, first.id]);
  let closed = 0;
  services.workspaceRegistry = registry;
  services.sessions.get = id => live.has(id) ? family.get(id) : undefined;
  services.sessionQuery = { async observeSession(id) {
    const member = family.get(id);
    return { source: live.has(id) ? 'live' : 'prepared', header: member.header, cursor: 2, data: member.readonlyView(), [Symbol.dispose]() { closed++; } };
  } };
  const capture = () => environments.captureSubagentEnvironment(host, session.id, [first.id, target.id]);
  const current = await capture();
  assert.equal(closed, 3);
  assert.equal(current(), true);
  await assert.rejects(service.captureSessionEnvironment(target.id), { code: 'permission/denied' });
  live.add(target.id);
  assert.equal(current(), true);
  target.states.workingDirectoryHost = { id: 'other', cwd: path };
  assert.equal(current(), false);
  await assert.rejects(capture(), { code: 'permission/denied' });
  target.states.workingDirectoryHost = null;
  first.states.environment = { id: 'e-a' };
  await assert.rejects(capture(), { code: 'permission/denied' });
  first.states.environment = null;
  assert.equal((await capture())(), true);
  await assert.rejects(environments.captureSubagentEnvironment(host, session.id, [target.id]), { code: 'permission/denied' });
  target.header.cwd = target.states.workingDirectory = resolve(path, '..');
  await assert.rejects(capture(), { code: 'permission/denied' });
});

// Load the pinned implementation with a temporary JSONL directory and no profile.
const runtime = process.env.DSH_PHASE_A_RUNTIME_ROOT;
test('RC1 session data, working-directory, environment and sandbox services verify live and cold scopes', { skip: !runtime }, async t => {
  const require = createRequire(resolve(runtime, 'package.json'));
  assert.equal(require('./package.json').version, '0.4.0-rc.1');
  const load = name => require(`@deepseek-ai/${name}`);
  const { Context, Service } = load('cordis');
  const { buildSessionHeader, checkSessionLog } = load('dsh-session');
  const { ArraySessionData } = load('dsh-session-data');
  const { path: cwd, registry } = fixture(t);
  const host = new Context();
  const store = new (load('dsh-session-store').SessionStore)(host);
  const dataService = new (load('dsh-session-data-persisted').PersistedSessionDataService)(host);
  const backend = new (load('dsh-session-persistence-jsonl').JsonlSessionPersistence)(host, { root: join(cwd, 'logs'), compression: 'none' });
  new (load('dsh-session-projection').SessionProjectionRegistry)(host);
  new (load('dsh-session-query').SessionQueryEngine)(host);
  host.provide('systemPrompt', { context() {}, getContextOrder: () => 0 });
  const directory = new (load('dsh-working-directory').WorkingDirectoryService)(host, {});
  const sandbox = new (load('dsh-sandbox-policy').SandboxPolicyService)(host, { mode: 'workspace-write' });
  await directory[Service.init]();
  await sandbox[Service.init]();
  await load('dsh-session-environment').apply(host);
  const service = new WorkspaceService(registry, undefined, { host });
  const id = 's-b';
  const header = buildSessionHeader(id, { cwd });
  const data = new ArraySessionData(checkSessionLog(id, header, [], 0, 'snapshot'), dataService);
  const live = store.prepare(data, { mode: 'create' });
  store.enter(live);
  store.announce(live);
  const scope = await service.captureSessionEnvironment(id);
  assert.equal(scope.identity, service.localWorkspaceEnvironment('b').identity);
  live.append('environment/change', { id: 'e-b' });
  assert.equal(service.environmentCurrent(id, scope), true);
  const release = sandbox.registerWritableRoot(live, resolve(cwd, '..'));
  assert.equal(service.environmentCurrent(id, scope), false);
  release();
  assert.equal(service.environmentCurrent(id, scope), true);
  live.append('workspace-root/change', { cwd, host: { id: 'remote', cwd } });
  assert.equal(service.environmentCurrent(id, scope), false);
  await assert.rejects(service.captureSessionEnvironment(id), { code: 'permission/denied' });

  const coldId = 's-a';
  const writer = await backend.create(buildSessionHeader(coldId, { cwd }));
  try {
    await writer.append([{ type: 'environment/change', seq: 0, time: 1, data: { id: 'e-a' } }]);
  } finally { await writer.close(); }
  const cold = await service.captureSessionEnvironment(coldId);
  assert.equal(cold.identity, service.localWorkspaceEnvironment('a').identity);
  assert.equal(service.environmentCurrent(coldId, cold), true);
  assert.equal(store.get(coldId), undefined);
});

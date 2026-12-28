import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { BridgeError, personalHash, platformCanonicalJson, sessionResumeInput } from '@dsh-mobile/protocol';
import { PersonalStore } from '@dsh-mobile/protocol/personal-store';
import { dispatchPersonal } from '../../mobile-protocol/lib/personal-dispatch.js';
import { PersonalOperations } from '../../../apps/mobile/src/personal/operations.ts';
import { PersonalPending } from '../../../apps/mobile/src/personal/sensitive/pending.ts';
import { runRc1Probe } from '../../../tools/bridge-probe/personal-rc1/run.mjs';
import { FileService } from '../src/files.ts';
import { PendingManager } from '../src/pending.ts';
import { PendingFreshness } from '../src/pending-freshness.ts';
import { SessionService } from '../src/sessions.ts';
import { WorkspaceService } from '../src/workspaces.ts';
import { createWorkbench, prepareWorkbench, WORKBENCH_CAPS, workbenchCaps, workbenchCatalog } from '../src/personal-workbench.ts';

const denied = { code: 'permission/denied' };
const operationId = 'a'.repeat(32);
const hostId = 'b'.repeat(32);
const sessionRule = (id, send = true) => ({ type: 'session', id, actions: send ? ['session.read', 'session.send'] : ['session.read'] });
const scope = { rules: [sessionRule('s1')] };
const rpc = (method, args, write = false) => ({ t: 'req', id: 'req', method, args, ...(write ? { operationId } : {}) });
const send = (sessionId = 's1') => rpc('session/send', { sessionId, requestId: operationId, mode: 'queue',
  content: [{ type: 'text', text: '  exactly once\n' }] }, true);
const list = (cursor, limit = 20) => rpc('session/list/page', { limit, ...(cursor ? { cursor } : {}) });
const event = (seq, type, data) => ({ type: 'event', event: { seq, time: seq, type, data } });
const message = text => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user', rpcId: hostId } });

function fixture(t) {
  const tmp = resolve('.tmp');
  mkdirSync(tmp, { recursive: true });
  const root = realpathSync.native(mkdtempSync(join(tmp, 'personal-workbench-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const path = join(root, 'work');
  mkdirSync(path);
  const workspaces = ['w1', 'w2'].map(id => ({ id, title: 'Project', sessionIds: [id === 'w1' ? 's1' : 's2'],
    defaultEnvironmentId: `env-${id}`, resources: [{ kind: 'dir', path }] }));
  const registry = {
    get: id => workspaces.find(w => w.id === id), list: () => workspaces, archivedSessionIds: [],
    resolveBySession: id => workspaces.find(w => w.sessionIds.includes(id)),
    environments: { get: id => ({ id, resources: workspaces.find(w => w.defaultEnvironmentId === id).resources }), mainDirectory: () => path },
  };
  const live = new Map(), logs = new Map(), records = [event(0, 'user/message', message('hello'))];
  function add(id, blank = false) {
    const states = { environment: null, workingDirectory: path, workingDirectoryHost: null, sandboxMode: null };
    const data = { getState: key => Object.hasOwn(states, key) ? { value: states[key], meta: { registered: true, error: false, seq: session.seq - 1 } } : undefined };
    const session = { id, header: { id, cwd: path }, seq: 1, states, readonlyView: () => data, blank };
    live.set(id, session);
    if (!blank) logs.set(id, personalHash(id));
    return session;
  }
  const s1 = add('s1');
  add('s2');
  const domain = {
    digest: 'd'.repeat(64), recheck() { if (state.unavailable) throw new BridgeError('permission/denied'); },
    async checkSession(id) { this.recheckSession(id, logs.get(id)); return logs.get(id); },
    recheckSession(id, identity) { this.recheck(); if (!identity || identity !== logs.get(id)) throw new BridgeError('permission/denied'); },
  };
  const state = { calls: [], frames: [], created: [], pending: [], mode: 'read-only', changes: [], hooks: new Map() };
  const services = {
    approval: { config: { policy: 'ask' }, overrideOf: () => undefined, request() {} },
    workspaceRegistry: registry, sandboxPolicy: { resolve: ({ session }) => ({ mode: session?.states.sandboxMode ?? state.mode,
      workspaceRoot: path, sessionId: session?.id, additionalWritableRoots: state.extra }) },
    sessions: { get: id => live.get(id), async flush(session) { logs.set(session.id, personalHash(session.id)); return true; } },
    sessionQuery: { async observeSession(id) {
      const session = live.get(id);
      state.onInspect?.();
      return { source: 'live', data: session.readonlyView(), header: session.header, cursor: session.seq - 1, [Symbol.dispose]() {} };
    } },
    typertGateway: { getPendingRemoteEvents: () => state.pending },
  };
  const controller = {
    async projections() { return { kind: 'sequenced', asOfSeq: 0, values: {} }; },
    async list() { return { items: [...live.values()].map(({ id, blank }) => ({ sessionId: id, blank, cwd: path,
      projections: { values: { title: id === 's2' ? 'private' : id, secret: true } } })) }; },
    async prompt(req) { state.calls.push(req); state.onPrompt?.(); return { accepted: true }; },
    async events(req) { state.calls.push(req); state.onPage?.(); return { cursor: records.length - 1, records, hasMore: false }; },
    async *follow(req, signal) {
      state.calls.push(req);
      state.followSignal = signal;
      state.onFollow?.();
      yield { type: 'snapshot', header: state.header ?? live.get(req.address.sessionId).header, cursor: records.length - 1,
        records, projections: { secret: 'private' }, hasMore: false, assistantStream: state.baseline };
      yield* state.changes;
      if (!signal.aborted) await new Promise(done => signal.addEventListener('abort', done, { once: true }));
    },
    async create(req) {
      state.calls.push(req);
      const id = 'new';
      add(id, true);
      registry.get(req.workspaceId).sessionIds.push(id);
      state.onCreate?.();
      return { sessionId: id };
    },
  };
  const ctx = { sessionController: controller, get: key => services[key], on(event, fn) {
    state.hooks.set(event, fn); return () => state.hooks.delete(event);
  } };
  const workspaceService = new WorkspaceService(registry, undefined, { host: ctx });
  const sessions = new SessionService(controller, { archivedSessionIds: () => registry.archivedSessionIds,
    workspaceOwnership: () => workspaceService.ownershipIndex() });
  t.after(() => sessions.dispose());
  const deps = { ctx, controller, workspaces: workspaceService, sessions, domain: async () => domain };
  const connect = async (rules = scope, changes = {}) => {
    const peer = { scope: rules, witness: await prepareWorkbench(deps, rules), bindingId: 'binding', grantRev: 1,
      connectionId: 'connection', caps: [...WORKBENCH_CAPS], emit: e => state.frames.push(e),
      recheck() { if (state.revoked) throw new BridgeError('permission/denied'); }, ...changes };
    const service = await createWorkbench(deps, peer);
    t.after(() => service.close());
    return { ...service, peer };
  };
  return { ctx, deps, s1, records, domain, state, path, registry, services, live, logs, connect };
}

test('personal M0 binds a durable session, filters before counting and queues exactly the mapped text', async t => {
  const { connect, state, deps, path } = fixture(t);
  const { peer, request, checkOperation } = await connect();
  assert.equal(platformCanonicalJson(JSON.parse(peer.witness)), peer.witness);
  assert.ok(!peer.witness.includes(JSON.stringify(path).slice(1, -1)));
  const page = await request(list());
  assert.equal(page.total, 1);
  assert.deepEqual(page.items.map(s => s.sessionId), ['s1']);
  assert.deepEqual(page.actionsBySession, { s1: ['session.read', 'session.send'] });
  assert.doesNotMatch(JSON.stringify(page), /private|cwd|projections/);
  const history = await request(rpc('session/history', { sessionId: 's1', throughSeq: Number.MAX_SAFE_INTEGER }));
  assert.equal(history.records[0].event.data.content[0].text, 'hello');
  assert.ok(!JSON.stringify(history).includes(hostId));
  assert.deepEqual(state.calls.shift(), { address: { kind: 'session', sessionId: 's1' } });
  assert.deepEqual(await request(send(), hostId), { accepted: true });
  assert.deepEqual(state.calls, [{ ...send().args, requestId: hostId }]);
  await checkOperation({ operationId, method: 'session/send', resourceId: 's1', status: 'accepted' });
  for (const req of [send('s2'), rpc('session/history', { sessionId: 's2', throughSeq: 0 })]) {
    await assert.rejects(request(req, hostId), denied);
  }
  await assert.rejects(checkOperation({ operationId, method: 'session/send', resourceId: 's2', status: 'accepted' }), denied);
  await assert.rejects(request(rpc('pending/list', {})), { code: 'capability/unavailable' });
  await assert.rejects(request({ ...send(), args: { ...send().args, mode: 'steer' } }, hostId), { code: 'protocol/args-invalid' });
  await assert.rejects(request(send()));
  await assert.rejects(createWorkbench(deps, { ...peer, scope: { rules: [sessionRule('s2')] } }), denied);
  assert.equal(state.calls.length, 1);
});

test('personal M0 rejects same-directory reassignment, policy, root and history swaps before any write', async t => {
  const { connect, registry, s1, path, state, logs, deps } = fixture(t);
  const { request, peer, checkOperation } = await connect();
  const reject = async () => {
    await assert.rejects(request(send(), hostId), denied);
    await assert.rejects(checkOperation({ operationId, method: 'session/send', resourceId: 's1', status: 'accepted' }), denied);
    assert.equal(state.calls.length, 0);
  };
  registry.archivedSessionIds.push('s1'); await reject(); registry.archivedSessionIds.pop();
  registry.get('w1').sessionIds.pop(); registry.get('w2').sessionIds.push('s1'); await reject();
  registry.get('w2').sessionIds.pop(); registry.get('w1').sessionIds.push('s1');
  s1.states.workingDirectoryHost = { id: 'other' }; await reject(); s1.states.workingDirectoryHost = null;
  state.extra = [path]; await reject(); state.extra = [];
  state.mode = 'danger-full-access'; await reject(); state.mode = 'read-only';
  renameSync(path, `${path}-old`); mkdirSync(path); await reject();
  logs.set('s1', personalHash('new-file'));
  await assert.rejects(request(rpc('session/history', { sessionId: 's1', throughSeq: 0 })), denied);
  await assert.rejects(createWorkbench(deps, peer), denied);
});

test('personal M0 guards dispatch, every late result, retired peers and read-only actions separately', async t => {
  const { connect, state, deps } = fixture(t);
  const reader = await connect({ rules: [sessionRule('s1', false)] });
  await assert.rejects(reader.request(send(), hostId), denied);
  await assert.rejects(prepareWorkbench(deps, { ...scope, validUntil: 1 }), denied);
  const unnegotiated = await connect(scope, { caps: ['session/list/page'] });
  assert.deepEqual((await unnegotiated.request(list())).actionsBySession.s1, ['session.read']);
  await assert.rejects(unnegotiated.request(send(), hostId), { code: 'capability/unavailable' });
  const client = await connect();
  state.onInspect = () => { state.revoked = true; };
  await assert.rejects(client.request(send(), hostId), denied);
  assert.equal(state.calls.length, 0);
  state.revoked = false; state.onInspect = undefined;
  state.onPage = () => { state.revoked = true; };
  await assert.rejects(client.request(rpc('session/history', { sessionId: 's1', throughSeq: 0 })), denied);
  state.revoked = false;
  state.onPrompt = () => { state.revoked = true; };
  await assert.rejects(client.request(send(), hostId), denied);
  assert.equal(state.calls.length, 2);
  state.revoked = false; client.close();
  await assert.rejects(client.request(list()), denied);
});

const creator = { rules: [{ type: 'workspace', id: 'w1', actions: ['session.create'] }] };
const create = (workspaceId = 'w1') => rpc('session/create', { workspaceId }, true);
const ledger = state => ({ created: () => state.created, commitCreated(operationId, resultId, resultWitness) {
  state.created.push({ operationId, resourceId: 'w1', resultId, resultWitness });
} });
const subscribe = (sessionId = 's1', extra) => rpc('session/subscribe', { sessionId, assistantStream: true, ...extra });
const tick = () => new Promise(done => setImmediate(done));

test('M1 create grants only the newly materialized blank session on the same device and revision', async t => {
  const { deps, state, connect, logs } = fixture(t);
  const catalog = await workbenchCatalog(deps);
  assert.equal(catalog.sessions[0].permission, 'read-only / ask');
  assert.deepEqual(catalog.workspaces.map(w => w.workspaceId), ['w1', 'w2']);
  const client = await connect(creator, ledger(state));
  assert.equal((await client.request(list())).total, 0);
  await assert.rejects(client.request(create('w2')), denied);
  await assert.rejects(client.request(send(), hostId), denied);
  assert.deepEqual(await client.request(create()), { sessionId: 'new', workspaceId: 'w1' });
  assert.deepEqual(state.calls, [{ workspaceId: 'w1' }]);
  assert.ok(logs.has('new') && state.created.length === 1);
  assert.deepEqual((await client.request(list())).actionsBySession, { new: ['session.read', 'session.send'] });
  client.close();
  const fresh = await createWorkbench(deps, { ...client.peer, connectionId: 'new-conn' });
  t.after(() => fresh.close());
  const op = { operationId, status: 'completed', method: 'session/create', resourceId: 'w1', resultId: 'new' };
  await fresh.checkOperation(op);
  await assert.rejects(fresh.checkOperation({ ...op, operationId: 'e'.repeat(32) }), denied);
  assert.deepEqual(await fresh.request(send('new'), hostId), { accepted: true });
  await assert.rejects(createWorkbench(deps, { ...client.peer, grantRev: 2 }), denied);
  await assert.rejects(createWorkbench(deps, { ...client.peer, bindingId: 'other' }), denied);
  logs.set('new', personalHash('swap'));
  await assert.rejects(fresh.checkOperation(op), denied);
  await assert.rejects(createWorkbench(deps, client.peer), denied);
});

test('M1 refuses create on changed workspace, unknown write, absent commit, substituted or unflushed result', async t => {
  for (const problem of ['workspace', 'commit', 'flush', 'swapped', 'revoked', 'existing']) {
    const { services, state, registry, connect, deps } = fixture(t);
    const client = await connect(creator, { ...ledger(state), ...(problem === 'commit' ? { commitCreated() {} } : {}) });
    if (problem === 'workspace') registry.get('w1').resources.push(...registry.get('w1').resources);
    if (problem === 'flush') services.sessions.flush = async () => false;
    if (problem === 'swapped') state.onCreate = () => { registry.get('w1').sessionIds.pop(); registry.get('w2').sessionIds.push('new'); };
    if (problem === 'revoked') state.onCreate = () => { state.revoked = true; };
    if (problem === 'existing') deps.controller.create = async () => ({ sessionId: 's1' });
    await assert.rejects(client.request(create()), undefined, problem);
    assert.equal(state.created.length, 0);
    if (problem === 'workspace') assert.equal(state.calls.length, 0);
    await assert.rejects(client.request(send('new'), hostId), denied);
  }
});

test('M1 authorized list cursors are connection-bound and only the current page has actions', async t => {
  const { connect, state } = fixture(t);
  const all = { rules: [sessionRule('s1'), sessionRule('s2', false)] };
  const alice = await connect(all);
  const bob = await connect(all, { connectionId: 'bob', bindingId: 'bob' });
  const first = await alice.request(list(undefined, 1));
  assert.equal(first.total, 2);
  assert.deepEqual(Object.keys(first.actionsBySession), ['s1']);
  assert.ok(first.nextCursor);
  await assert.rejects(bob.request(list(first.nextCursor)));
  assert.deepEqual((await alice.request(list(first.nextCursor))).actionsBySession, { s2: ['session.read'] });
  await assert.rejects(alice.request(send('s2'), hostId), denied);
  assert.equal(state.calls.length, 0);
});

test('M1 only projects public chat text in history, resumed snapshots, assistant baseline and live frames', async t => {
  const { connect, state, records } = fixture(t);
  const client = await connect();
  await assert.rejects(client.request(subscribe('s2')), denied);
  assert.equal(state.calls.length, 0);
  records.push(event(1, 'tool/result', { message: { content: [{ type: 'text', text: 'private' }] } }),
    event(2, 'user/message', { ...message('private'), source: { kind: 'runtime-context' } }),
    event(3, 'assistant/message', { turn: 1, step: 1, stream: ['private'], message: {
      content: [{ type: 'text', text: 'answer' }, { type: 'tool-call', arguments: 'private' }] } }));
  state.pending = [{ event: 'approval/request', agentId: 's2' }];
  state.baseline = { revision: 3, activeAttempt: { attemptId: 'a', startedAfterSeq: 3, turn: 2, step: 1, nextIndex: 2,
    stream: [{ type: 'reasoning-chunks', texts: ['private'] }, { type: 'text-chunks', index: 1, texts: ['ok'] }] } };
  const chunk = (index, type, text) => ({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a', revision: index + 2,
    index, time: index, chunk: { type, index: 1, text, extra: 'private' } } });
  state.changes.push(chunk(2, 'reasoning-delta', 'private'), chunk(3, 'text-delta', 'done'),
    event(4, 'approval/asked', { toolName: 'private' }), event(6, 'tool/result', { secret: true }));
  const { subId, snapshot } = await client.request(subscribe());
  assert.deepEqual(state.frames, []);
  assert.deepEqual(snapshot.header, { id: 's1' });
  assert.deepEqual(snapshot.projections, { pendingOnHost: false });
  assert.deepEqual(snapshot.records.map(r => r.event.seq), [0, 1, 2, 3]);
  assert.equal(snapshot.records[3].event.data.message.content[0].text, 'answer');
  assert.doesNotMatch(JSON.stringify(snapshot), /"private"|cwd|rpcId|tool-call|reasoning/);
  await tick();
  assert.deepEqual(state.frames.map(f => f.t), ['assistant', 'assistant', 'event', 'sub_end']);
  assert.equal(state.frames[1].frame.chunk.text, 'done');
  assert.deepEqual(state.frames.at(-1), { t: 'sub_end', subId, reason: 'resync-required' });
  assert.equal(state.followSignal.aborted, true);
  assert.doesNotMatch(JSON.stringify(state.frames), /"private"|toolName|reasoning/);
  const history = await client.request(rpc('session/history', { sessionId: 's1', throughSeq: 3 }));
  assert.deepEqual(history.records, snapshot.records);
  const digest = createHash('sha256').update(sessionResumeInput('s1', snapshot.records)).digest('hex');
  const resumed = await client.request(subscribe('s1', { resume: { digest, count: 4 } }));
  assert.equal(resumed.resumedDigest, digest);
  assert.deepEqual(resumed.snapshot.records, []);
});

test('M1 pending hints follow the exact subscription, contain no decision details, and stop on close', async t => {
  const { connect, state, deps } = fixture(t);
  const client = await connect();
  const { subId } = await client.request(subscribe());
  const hook = state.hooks.get('approval/request');
  const done = Promise.withResolvers();
  const outcome = hook({ agent: { id: 's1' } }, () => {
    state.pending.push({ agentId: 's1', event: 'approval/request', secret: 'private' });
    return done.promise;
  });
  await tick();
  const notice = { t: 'pending_on_host', sessionId: 's1', subId, pending: true };
  assert.deepEqual(state.frames, [notice]);
  state.pending = []; done.resolve('allowed-once');
  assert.equal(await outcome, 'allowed-once');
  await tick();
  assert.deepEqual(state.frames[1], { ...notice, pending: false });
  await client.request(rpc('session/unsubscribe', { subId }));
  assert.equal(state.frames.at(-1).reason, 'unsubscribed');
  client.close();
  assert.equal(state.hooks.size, 0);
  assert.deepEqual(deps.sessions.activeSubscriptionIds(), []);
});

test('M1 revocation during open or while pumping discards late frames and closes follows', async t => {
  const { connect, state, deps } = fixture(t);
  const client = await connect();
  state.onFollow = () => { state.revoked = true; };
  await assert.rejects(client.request(subscribe()), denied);
  state.revoked = false; state.onFollow = undefined;
  state.changes.push(event(1, 'user/message', message('late')));
  await client.request(subscribe());
  state.revoked = true;
  await tick();
  assert.deepEqual(state.frames, []);
  assert.deepEqual(deps.sessions.activeSubscriptionIds(), []);
});

test('M1 avoids stale write claims and keeps independently granted history readable', async t => {
  const { connect, deps, state, services, registry, path } = fixture(t);
  const client = await connect();
  services.approval.config.policy = 'never';
  assert.deepEqual((await client.request(list())).actionsBySession.s1, ['session.read']);
  await assert.rejects(client.request(send(), hostId), denied);
  delete services.approval;
  assert.equal((await workbenchCatalog(deps)).sessions[0].canSend, false);
  assert.equal((await client.request(rpc('session/history', { sessionId: 's1', throughSeq: 0 }))).records.length, 1);
  assert.equal(state.calls.length, 1);
  registry.get('w1').id = path;
  await assert.rejects(prepareWorkbench(deps, { rules: [sessionRule('s1', false)] }), denied);
});

test('M1 mismatched opening identity and malformed sequence cannot publish data or keep a hidden subscription', async t => {
  const { connect, state, deps, records } = fixture(t);
  const client = await connect();
  state.header = { id: 's2' };
  await assert.rejects(client.request(subscribe()), denied);
  state.header = { id: 's1' };
  records[0].event.seq = 13;
  await assert.rejects(client.request(subscribe()), denied);
  assert.deepEqual(deps.sessions.activeSubscriptionIds(), []);
  records[0].event.seq = 0;
  state.changes.push(event(undefined, 'user/message', message('private')));
  const { subId } = await client.request(subscribe());
  await tick();
  assert.deepEqual(state.frames, [{ t: 'sub_end', subId, reason: 'resync-required' }]);
  assert.deepEqual(deps.sessions.activeSubscriptionIds(), []);
  await assert.rejects(client.request(rpc('session/unsubscribe', { subId })), { code: 'protocol/args-invalid' });
});

test('M1 no pending hint after the shared session lifecycle has retired the subscription', async t => {
  const { connect, state, deps } = fixture(t);
  const client = await connect();
  await client.request(subscribe());
  deps.sessions.retireDeletedSession('s1');
  state.pending.push({ agentId: 's1', event: 'user-questions/request' });
  await state.hooks.get('user-questions/request')({ agent: { id: 's1' } }, () => Promise.resolve());
  await tick();
  assert.deepEqual(state.frames, []);
});

test('M1 an ungrouped grant stays independent of same-root workspaces and never allows ungrouped creation', async t => {
  const { connect, state, registry, path } = fixture(t);
  registry.get('w1').sessionIds.pop();
  const client = await connect({ rules: [...scope.rules, ...creator.rules] }, ledger(state));
  const page = await client.request(list());
  assert.equal(page.total, 1);
  assert.equal(page.items[0].workspaceId, undefined);
  assert.deepEqual(await client.request(send(), hostId), { accepted: true });
  for (const args of [{}, { cwd: path }, { workspaceId: '' }, { workspaceId: 'w1', allowUngrouped: true }]) {
    await assert.rejects(client.request(rpc('session/create', args, true)), { code: 'protocol/args-invalid' });
  }
  registry.get('w2').sessionIds.push('s1');
  await assert.rejects(client.request(send(), hostId), denied);
  assert.equal(state.calls.length, 1);
});

test('M1 isolated RC1 materializes only the permitted new session and verifies its receipt on a cold restart', {
  skip: !process.env.DSH_INSTALL_DIR && 'requires an installed RC1 CLI',
}, () => {
  const result = runRc1Probe(new URL('./fixtures/personal-create.mjs', import.meta.url));
  assert.equal(result.materialized, 3);
  assert.equal(result.stableSessionIdentities, 3);
  assert.equal(result.createdAndFlushed, true);
  assert.equal(result.coldCreationVerified, true);
  assert.equal(result.ungroupedExcluded, 2);
  assert.equal(result.targetCalls, 0);
  assert.equal(result.recoveryCalls, 0);
  assert.equal(result.externalConnections, 0);
  assert.equal(result.cleaned, true);
});

const sensitive = (...actions) => ({ rules: [{ type: 'session', id: 's1', actions: ['session.read', ...actions] }] });
const fileScope = sensitive('file.read');
const fileTarget = { sessionId: 's1', target: { seq: 1, index: 0 } };
const fileRead = (expectedVersion, changes) => rpc('file/read', { ...fileTarget, offset: 0, length: 3, purpose: 'download', expectedVersion, ...changes });

function withFiles(t) {
  const f = fixture(t);
  const { deps, records, state, path } = f;
  const file = join(path, 'answer.txt'), outside = join(dirname(path), 'private.txt');
  writeFileSync(file, 'abcdef'); writeFileSync(outside, 'secret');
  records.push(event(1, 'deliverables/presented', { turn: 1, callId: 'call', files: [{ path: file }, { path: outside }] }));
  deps.controller.events = async ({ throughSeq = 1, beforeSeq }) => ({ cursor: throughSeq, records: records.slice(0, beforeSeq), hasMore: false });
  const reads = [];
  const stat = target => ({ type: lstatSync(target).isFile() ? 'file' : 'other', size: lstatSync(target).size,
    version: state.version ?? 'private-host-version' });
  const fs = {
    resolve: async input => realpathSync.native(input), processPath: target => target,
    contains: (parent, child) => child.startsWith(parent + sep), stat: async target => stat(target), lstat: async target => stat(target),
    async readByteRange(target, { offset, length }, signal) {
      reads.push(target);
      const data = readFileSync(target).subarray(offset, offset + length);
      await state.onRead?.(signal);
      return state.substitute ?? data;
    },
  };
  deps.files = new FileService({ fs, sessions: deps.sessions, workspaceRoot: async () => path });
  return { ...f, file, outside, reads };
}

test('M2 file access requires its own action, all file capabilities and an authorized workspace', async t => {
  const { connect, deps, registry, reads } = withFiles(t);
  assert.ok(workbenchCaps(deps).includes('file/read'));
  assert.equal((await workbenchCatalog(deps)).sessions[0].canReadFiles, true);
  const readOnly = await connect(scope);
  await assert.rejects(readOnly.request(rpc('file/list', { sessionId: 's1' })), denied);
  const partial = await connect(fileScope, { caps: ['file/list', 'session/list/page'] });
  assert.deepEqual((await partial.request(list())).actionsBySession.s1, ['session.read']);
  await assert.rejects(partial.request(rpc('file/list', { sessionId: 's1' })));
  const client = await connect(fileScope);
  await assert.rejects(client.request(rpc('file/stat', { ...fileTarget, sessionId: 's2' })), denied);
  await assert.rejects(client.request(rpc('file/stat', { ...fileTarget, path: 'x' })), { code: 'protocol/args-invalid' });
  await assert.rejects(client.request(send(), hostId), denied);
  registry.get('w1').sessionIds.pop();
  await assert.rejects(prepareWorkbench(deps, fileScope), denied);
  assert.equal(reads.length, 0);
});

test('M2 file metadata and windows are path-free, scoped to one declaration, socket and unchanged physical file', async t => {
  const { connect, file, reads, state, records, outside } = withFiles(t);
  const client = await connect(fileScope);
  assert.deepEqual((await client.request(list())).actionsBySession.s1, ['session.read', 'file.read']);
  const page = await client.request(rpc('file/list', { sessionId: 's1' }));
  const stat = await client.request(rpc('file/stat', fileTarget));
  assert.deepEqual(page.items, [{ seq: 1, index: 0, ...stat }]);
  assert.match(stat.version, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(stat.name, 'answer.txt');
  assert.equal(stat.previewable, true);
  assert.doesNotMatch(JSON.stringify(page), /workspaceRoot|path|private/);
  for (const index of [1, 2]) await assert.rejects(client.request(rpc('file/stat', { sessionId: 's1', target: { seq: 1, index } })));
  assert.deepEqual(new Set(reads), new Set([file]));
  const first = await client.request(fileRead(stat.version));
  assert.deepEqual(first, { offset: 0, data: 'YWJj', length: 3, bytes: 6, version: stat.version, kind: 'text', eof: false });
  const other = await connect(fileScope, { connectionId: 'other' });
  await assert.rejects(other.request(fileRead(stat.version)), { code: 'file/conflict' });
  state.version = 'changed';
  await assert.rejects(client.request(fileRead(stat.version, { offset: 3 })), { code: 'file/conflict' });
  state.version = undefined;
  renameSync(file, `${file}.old`); writeFileSync(file, 'ABCDEF');
  await assert.rejects(client.request(fileRead(stat.version, { offset: 3 })), { code: 'file/conflict' });
  records[1].event.data.files[0].path = outside;
  await assert.rejects(client.request(fileRead(stat.version)));
  assert.ok(!reads.includes(outside));
});

test('M2 file reads never sample hard links or directory junctions and recheck after each async window', async t => {
  const { connect, file, path, records, state, reads, outside } = withFiles(t);
  const client = await connect(fileScope);
  const link = join(path, 'link.txt');
  linkSync(outside, link);
  const alias = join(path, 'alias');
  symlinkSync(dirname(outside), alias, process.platform === 'win32' ? 'junction' : 'dir');
  records[1].event.data.files.push({ path: link }, { path: join(alias, 'private.txt') });
  const { items } = await client.request(rpc('file/list', { sessionId: 's1' }));
  assert.deepEqual(items.map(item => item.name), ['answer.txt']);
  assert.deepEqual(new Set(reads), new Set([file]));
  state.onRead = () => { state.version = 'swap-in-flight'; };
  await assert.rejects(client.request(fileRead(items[0].version)), { code: 'file/conflict' });
  state.version = undefined;
  state.onRead = () => { state.revoked = true; };
  await assert.rejects(client.request(fileRead(items[0].version)), denied);
});

test('M2 file cancellation and shutdown interrupt only the original connection', async t => {
  const { connect, state } = withFiles(t);
  const client = await connect(fileScope);
  const other = await connect(fileScope, { connectionId: 'second' });
  const { version } = await client.request(rpc('file/stat', fileTarget));
  for (const closing of [false, true]) {
    const ready = Promise.withResolvers();
    state.onRead = signal => { ready.resolve(signal); return new Promise(done => signal.addEventListener('abort', done, { once: true })); };
    const pending = client.request(fileRead(version));
    const signal = await ready.promise;
    await other.request(rpc('file/read/abort', fileTarget));
    assert.equal(signal.aborted, false);
    if (closing) client.close(); else await client.request(rpc('file/read/abort', fileTarget));
    assert.equal(signal.aborted, true);
    await assert.rejects(pending);
  }
});

test('M2 an alias swapped only for the byte window cannot substitute another file with the same size', async t => {
  const { state, connect } = withFiles(t);
  const client = await connect(fileScope);
  const { version } = await client.request(rpc('file/stat', fileTarget));
  state.substitute = Buffer.from('secret');
  await assert.rejects(client.request(fileRead(version)), { code: 'file/conflict' });
});

test('M2 real RC1 fs-local supports only versioned local declared windows and no binary preview', {
  skip: !process.env.DSH_INSTALL_DIR && 'requires the RC1 filesystem implementation',
}, async t => {
  const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  assert.equal(load('./package.json').version, '0.4.0-rc.1');
  const { connect, deps, file, path } = withFiles(t);
  const ctx = new (load('@deepseek-ai/cordis').Context)();
  t.after(() => ctx.fiber.dispose());
  const fs = new (load('@deepseek-ai/dsh-fs-local').LocalFileSystem)(ctx, { cwd: path, diffBasisMaxBytes: 1024 * 1024 });
  deps.files = new FileService({ fs, sessions: deps.sessions, workspaceRoot: async () => path });
  const client = await connect(fileScope);
  const { items: [entry] } = await client.request(rpc('file/list', { sessionId: 's1' }));
  assert.equal(entry.name, 'answer.txt');
  assert.equal((await client.request(fileRead(entry.version, { purpose: 'preview', offset: 3 }))).data, 'ZGVm');
  writeFileSync(file, Buffer.alloc(5000));
  const binary = await client.request(rpc('file/stat', fileTarget));
  assert.equal(binary.kind, 'binary');
  assert.equal(binary.previewable, false);
  await assert.rejects(client.request(fileRead(binary.version, { purpose: 'preview' })), denied);
  assert.equal((await client.request(fileRead(binary.version, { offset: 4999 }))).data, 'AA==');
});

const pendingList = rpc('pending/list', {});
const prompts = [{ id: 'q1', question: 'Proceed?', options: [{ label: 'yes' }, { label: 'no' }] }];
const answers = [{ id: 'q1', selected: ['yes'] }];
const decide = ({ kind, sessionId, pendingId, interactionKey }, changes) => rpc(`${kind}/respond`, { sessionId, pendingId, interactionKey,
  ...(kind === 'approval' ? { value: 'allowed-once' } : { answers }), ...changes }, true);

function withPending(t, strict = true) {
  const f = fixture(t);
  const { deps, state, services, s1, records } = f;
  const listeners = new Set(), submitted = [];
  const owner = { ready: true, async respond(eventId, result) {
    submitted.push({ eventId, result });
    await state.onSubmit?.();
    return { ok: true };
  } };
  state.agent = { id: 's1', session: s1 };
  services.agents = { get: id => id === 's1' ? state.agent : undefined };
  const userQuestions = { answer(agent, callId, payload) { submitted.push({ agent, callId, payload }); return true; } };
  services.userQuestions = userQuestions;
  deps.ctx.userQuestions = userQuestions;
  s1.snapshotEvents = () => records.map(r => r.event);
  const pending = new PendingManager({ personal: true, owner, userQuestions, activeAgent: services.agents.get, now: () => state.clock ?? Date.now(),
    claimFreshRequest: frame => state.freshness ? state.freshness.claim(frame) : () => state.withdrawn !== frame.eventId,
    sessions: deps.sessions, strictApprovalEvidence: strict, log() {}, sendTo: (sink, frame) => sink.send(frame),
    broadcast: (frame, id) => { for (const fn of listeners) fn(frame, id); } });
  t.after(() => pending.dispose());
  pending.onOwnerReady({ generation: 1, clientId: 'owner' });
  Object.assign(deps, { pending, ownerReady: true, onPending(listener) { listeners.add(listener); return () => listeners.delete(listener); } });
  const append = (type, data) => {
    const record = event(records.length, type, data);
    records.push(record); s1.seq = records.length;
    pending.onSessionEvent('s1', record.event);
  };
  append('turn/start', { turn: 1 });
  const approval = (id = 'a', material = true) => {
    if (material) {
      append('tool/call', { callId: id, name: 'pwsh', arguments: JSON.stringify({ command: `test-${id}` }) });
      append('approval/asked', { id: `audit-${id}`, toolName: 'pwsh', callId: id });
    }
    pending.onWaterfall({ type: 'waterfall', event: 'approval/request', eventId: `owner-${id}`, agentId: 's1',
      request: { callId: id, toolName: 'pwsh' } });
  };
  const question = () => {
    append('tool/call', { callId: 'q', name: 'ask_user_question', arguments: JSON.stringify({ questions: prompts }) });
    const view = { active: [{ callId: 'q', questions: structuredClone(prompts), state: 'open' }], settled: [] };
    s1.states.userQuestions = { questions: view };
    deps.controller.projections = async () => ({ kind: 'sequenced', asOfSeq: s1.seq - 1, values: { userQuestions: view } });
    pending.onWaterfall({ type: 'waterfall', event: 'user-questions/request', eventId: 'owner-q', agentId: 's1',
      request: { wait: { callId: 'q', timed: true }, questions: prompts } });
    return view;
  };
  return { ...f, submitted, append, approval, question, pending, owner, listeners };
}

// Actual phone code, Bridge and dual SQLite receipts. Only the host session, owner and Android storage are fixtures.
async function delayedDecision(t, kind, drop = false) {
  let store;
  // Node runs after hooks in registration order. Release SQLite before the enclosing fixture directory.
  t.after(() => store?.close());
  const f = withPending(t);
  const bytes = (length, n) => Buffer.alloc(length, n).toString('base64url');
  const identity = { kind: 'workbench', targetId: bytes(16, 1), signKey: bytes(32, 2), pin: bytes(32, 3) };
  const dir = join(dirname(f.path), 'ledger');
  mkdirSync(dir, { mode: 0o700 });
  store = new PersonalStore(dir, identity, true);
  const scope = sensitive(`pending.${kind}`);
  const binding = store.bind({ bindingId: bytes(16, 4), deviceKey: bytes(32, 5), deviceName: 'test', scope,
    witness: await prepareWorkbench(f.deps, scope) });
  let journal = null, writes = 0, queries = 0;
  const connect = async connectionId => {
    const service = await f.connect(scope, { ...binding, connectionId });
    const call = req => dispatchPersonal(store, service.peer, service, req);
    const phone = { binding: { ...binding, kind: 'workbench', targetId: identity.targetId, keyRef: 'test' },
      context: { ownerRef: 'owner', limits: { maxFrameBytes: 8192 } }, check: service.peer.recheck, supports: () => true,
      native: { randomBytes: () => Buffer.from(operationId, 'hex').toString('base64url'), personalStorageGet: () => journal,
        personalStorageSet: (_ref, _key, raw) => { journal = raw; } },
      async dispatch(req) {
        writes++;
        assert.equal(JSON.parse(journal).rows[0].status, 'unknown');
        const result = await call(req);
        if (drop) throw new Error('lost acknowledgement');
        return result;
      },
      read(method, args) { if (method === 'personal/operation/get') queries++; return call(rpc(method, args)); },
    };
    return { phone, service, ops: new PersonalOperations(phone) };
  };
  const first = await connect('first');
  const cards = new PersonalPending(first.phone, { sessionId: 's1', canApprove: kind === 'approval', canAnswer: kind === 'question' });
  if (kind === 'approval') f.approval();
  else {
    const view = f.question();
    view.active[0].state = 'continued';
    f.append('tool/result', { message: { toolCallId: 'q', content: [{ type: 'text', text: '{"pending":true,"callId":"q"}' }] } });
  }
  const [card] = await cards.list();
  const op = await cards.submit(first.ops, card, kind === 'approval' ? { kind, value: 'allowed-once' } : { kind, answers });
  assert.equal(op.status, drop ? 'unknown' : 'accepted');
  assert.equal(store.lookup(binding.bindingId, 1, operationId).status, 'accepted');
  assert.doesNotMatch(journal, /allowed-once|Proceed|yes/);
  first.service.close();
  const next = await connect('reconnected');
  const settle = () => kind === 'approval' ? f.append('approval/decided', { id: 'audit-a', outcome: 'allowed-once' })
    : f.append('user/message', { source: { kind: 'user-question-reply', callId: 'q' },
      content: [{ type: 'text', text: JSON.stringify({ callId: 'q', answers }) }] });
  return { ...f, binding, store, settle, recover: async () => (await next.ops.recover())[0].status,
    counts: () => ({ queries, writes, host: f.submitted.length }), reopen() {
      store.close(); store = new PersonalStore(dir, identity); return store.lookup(binding.bindingId, 1, operationId);
    } };
}

for (const kind of ['approval', 'question']) {
  test(`A03 late ${kind} evidence completes the original receipt after reconnect without replay`, async t => {
    const f = await delayedDecision(t, kind, true);
    assert.equal(await f.recover(), 'accepted');
    f.settle();
    f.services.sessions.flush = async () => false;
    assert.equal(await f.recover(), 'accepted');
    f.services.sessions.flush = async () => true;
    assert.equal(await f.recover(), 'completed');
    assert.equal(await f.recover(), 'completed');
    assert.deepEqual(f.counts(), { queries: 3, writes: 1, host: 1 });
    assert.deepEqual(f.reopen(), { method: `${kind}/respond`, status: 'completed', operationId, resourceId: 's1' });
  });

  test(`A03 late ${kind} cannot settle after owner turnover, Agent swap, duplicate evidence or loss of scope`, async t => {
    for (const change of ['owner', 'agent', 'duplicate', 'revoked', 'wrong-call', 'different-args', 'missing', 'expired']) {
      const f = await delayedDecision(t, kind);
      f.settle();
      f.services.sessions.flush = async () => {
        if (change === 'owner') f.pending.onOwnerReady({ generation: 2, clientId: 'replacement' });
        if (change === 'agent') f.state.agent = { ...f.state.agent };
        if (change === 'duplicate') f.settle();
        if (change === 'revoked') f.state.revoked = true;
        if (change === 'wrong-call') f.records.find(r => r.event.type === 'tool/call').event.data.callId = 'different';
        if (change === 'different-args') f.records.find(r => r.event.type === 'tool/call').event.data.arguments = '{}';
        if (change === 'expired') f.state.clock = Date.now() + 3_600_000;
        if (change === 'missing') f.records.pop();
        return true;
      };
      if (change === 'revoked') await assert.rejects(f.recover(), denied);
      else assert.equal(await f.recover(), 'accepted', change);
      assert.equal(f.store.lookup(f.binding.bindingId, 1, operationId).status, 'accepted');
      assert.deepEqual(f.counts(), { queries: 1, writes: 1, host: 1 });
    }
  });
}

test('A03 Web matching the phone decision before or during late flush never completes the phone receipt', async t => {
  for (const during of [false, true]) {
    const f = await delayedDecision(t, 'approval');
    if (!during) f.pending.onCancel('owner-a');
    f.settle();
    f.services.sessions.flush = async () => { f.pending.onCancel('owner-a'); return true; };
    assert.equal(await f.recover(), 'accepted');
    assert.equal(f.reopen().status, 'accepted');
    assert.deepEqual(f.counts(), { queries: 1, writes: 1, host: 1 });
  }
});

test('M2 independent capabilities, action filters and recipient revisions hide unproved and cross-kind requests', async t => {
  const { deps, connect, approval, question, submitted } = withPending(t);
  assert.ok(workbenchCaps(deps).includes('pending/list'));
  assert.ok(!workbenchCaps(withPending(t, false).deps).includes('pending/list'));
  const a = await connect(sensitive('pending.approval'));
  const q = await connect(sensitive('pending.question'), { bindingId: 'other', connectionId: 'other' });
  assert.deepEqual((await a.request(list())).actionsBySession.s1, ['session.read', 'pending.approval']);
  assert.deepEqual((await q.request(list())).actionsBySession.s1, ['session.read', 'pending.question']);
  approval('absent', false);
  assert.deepEqual((await a.request(pendingList)).items, []);
  approval();
  const page = await a.request(pendingList);
  assert.deepEqual(page.items.map(item => item.callId), ['a']);
  assert.equal(page.items[0].commandText, 'test-a');
  question();
  assert.deepEqual(await a.request(pendingList), page);
  const card = (await q.request(pendingList)).items[0];
  assert.equal(card.kind, 'question');
  await assert.rejects(a.request(decide(card)), denied);
  await assert.rejects(q.request(decide(page.items[0])), denied);
  await assert.rejects(a.request(send(), hostId), denied);
  assert.deepEqual(submitted, []);
});

test('M2 approval requires this connection, exact call, live Agent, witnessed target and a current owner', async t => {
  const { connect, state, approval, owner, submitted, pending } = withPending(t);
  const client = await connect(sensitive('pending.approval'));
  approval(); approval('b');
  const [a, b] = (await client.request(pendingList)).items;
  const op = { operationId, method: 'approval/respond', status: 'intent', resourceId: 's1' };
  await client.checkOperation(op, decide(a));
  await assert.rejects(client.checkOperation(op, decide(a, { interactionKey: b.interactionKey })), denied);
  await assert.rejects(client.request(decide(a, { sessionId: 's2' })), denied);
  const other = await connect(sensitive('pending.approval'), { connectionId: 'other' });
  await other.request(pendingList);
  await assert.rejects(other.request(decide(a)), denied);
  const original = state.agent;
  state.agent = { ...original };
  await assert.rejects(client.request(decide(a)), denied);
  state.agent = original;
  owner.ready = false;
  await assert.rejects(client.request(decide(a)));
  owner.ready = true;
  pending.onCancel('owner-a');
  await assert.rejects(client.request(decide(a)), denied);
  assert.deepEqual(submitted, []);
  const receipt = await client.request(decide(b));
  assert.deepEqual(receipt, { submitted: true, settleState: 'submitted' });
  assert.deepEqual(submitted, [{ eventId: 'owner-b', result: { kind: 'result', value: 'allowed-once' } }]);
  await assert.rejects(other.request(decide(b)));
  assert.equal(submitted.length, 1);
});

test('M2 Web wins a race without turning a matching HTTP receipt into a phone settlement', async t => {
  const { connect, state, pending, approval, append, submitted } = withPending(t);
  const client = await connect(sensitive('pending.approval'));
  const { subId } = await client.request(subscribe());
  approval();
  await tick();
  const frame = state.frames.find(f => f.t === 'approval/request');
  assert.equal(frame.subId, subId);
  const card = (await client.request(pendingList)).items[0];
  assert.equal(card.interactionKey, frame.interactionKey);
  state.onSubmit = () => {
    pending.onCancel('owner-a');
    append('approval/decided', { id: 'audit-a', outcome: 'rejected' });
  };
  await assert.rejects(client.request(decide(card)), { code: 'operation/unknown' });
  await tick();
  const closed = state.frames.find(f => f.t === 'interaction/closed');
  assert.equal(closed.external, true);
  assert.equal(closed.outcome.value, 'rejected');
  assert.equal(closed.interactionKey, card.interactionKey);
  assert.ok(!JSON.stringify(closed).includes('owner-'));
  await assert.rejects(client.request(decide(card)));
  assert.equal(submitted.length, 1);
});

test('M2 approved evidence settles only after matching durable audit and successful flush', async t => {
  for (const durable of [true, false]) {
    const { connect, state, approval, append, services } = withPending(t);
    const client = await connect(sensitive('pending.approval'));
    approval();
    const [card] = (await client.request(pendingList)).items;
    services.sessions.flush = async () => durable;
    state.onSubmit = () => append('approval/decided', { id: 'audit-a', outcome: 'allowed-once' });
    const result = await client.request(decide(card));
    assert.deepEqual(result, { submitted: true, settleState: durable ? 'settled' : 'submitted' });
  }
});

test('M2 a matching Web decision followed by an owner cancellation during flush stays unknown', async t => {
  const { connect, state, approval, append, services, pending } = withPending(t);
  const client = await connect(sensitive('pending.approval'));
  approval();
  const [card] = (await client.request(pendingList)).items;
  state.onSubmit = () => append('approval/decided', { id: 'audit-a', outcome: 'allowed-once' });
  services.sessions.flush = async () => { pending.onCancel('owner-a'); return true; };
  await assert.rejects(client.request(decide(card)), { code: 'operation/unknown' });
});

test('M2 an orphaned settlement notification cannot replace evidence in the flushed session', async t => {
  for (const kind of ['approval', 'question']) {
    for (const recorded of [false, true]) {
      const { connect, state, approval, question, append, pending, s1 } = withPending(t);
      const client = await connect(sensitive(`pending.${kind}`));
      if (kind === 'approval') approval(); else question();
      const [card] = (await client.request(pendingList)).items;
      const [type, data] = kind === 'approval' ? ['approval/decided', { id: 'audit-a', outcome: 'allowed-once' }]
        : ['tool/result', { message: { toolCallId: 'q', content: [{ type: 'text', text: JSON.stringify({ answers }) }] } }];
      state.onSubmit = () => {
        if (recorded) append(type, data);
        else pending.onSessionEvent('s1', event(s1.seq, type, data).event);
      };
      assert.deepEqual(await client.request(decide(card)), { submitted: true, settleState: recorded ? 'settled' : 'submitted' });
    }
  }
});

test('M2 losing the active Agent registry or the question projection withdraws matching actions immediately', async t => {
  const { connect, services, deps, question, submitted } = withPending(t);
  const client = await connect(sensitive('pending.approval', 'pending.question'));
  question();
  const [card] = (await client.request(pendingList)).items;
  delete deps.controller.projections;
  assert.deepEqual((await client.request(pendingList)).items, []);
  await assert.rejects(client.request(decide(card)));
  assert.ok(workbenchCaps(deps).includes('approval/respond'));
  delete services.agents;
  assert.equal(workbenchCaps(deps).includes('pending/list'), false);
  assert.deepEqual(submitted, []);
});

test('M2 continued question invalidates old cards and validates the exact active batch and answer choices', async t => {
  const { connect, state, question, append, submitted } = withPending(t);
  const client = await connect(sensitive('pending.question'));
  const view = question();
  const [first] = (await client.request(pendingList)).items;
  view.active[0].state = 'continued';
  append('tool/result', { message: { toolCallId: 'q', content: [{ type: 'text', text: '{"pending":true,"callId":"q"}' }] } });
  await assert.rejects(client.request(decide(first)), denied);
  const [current] = (await client.request(pendingList)).items;
  assert.equal(current.phase, 'continued');
  await assert.rejects(client.request(decide(current, { answers: [{ id: 'q1', selected: ['invalid'] }] })));
  view.active[0].questions[0].question = 'different';
  await assert.rejects(client.request(decide(current)), denied);
  view.active[0].questions = structuredClone(prompts);
  assert.equal(submitted.length, 0);
  assert.deepEqual(await client.request(decide(current)), { submitted: true, settleState: 'queued' });
  assert.deepEqual(submitted, [{ agent: state.agent, callId: 'q', payload: { answers } }]);
});

test('M2 unauthorized details, late decisions and closures never cross the pending subscription', async t => {
  const { connect, state, question, approval, append, listeners, submitted } = withPending(t);
  const client = await connect(sensitive('pending.approval'));
  await client.request(subscribe());
  question();
  await tick();
  assert.equal(state.frames.length, 0);
  approval();
  const [card] = (await client.request(pendingList)).items;
  state.frames.length = 0;
  state.onInspect = () => { state.revoked = true; };
  await assert.rejects(client.request(decide(card)));
  append('approval/decided', { id: 'audit-a', outcome: 'allowed-once' });
  await tick();
  assert.deepEqual(state.frames, []);
  assert.equal(submitted.length, 0);
  client.close();
  assert.equal(listeners.size, 0);
});

test('M2 actual freshness claims reject owner backlog and a waterfall that expired during verification', async t => {
  const { connect, state, approval, services, submitted } = withPending(t);
  const observers = new Map();
  const freshness = state.freshness = new PendingFreshness(services.typertGateway, (event, handler) => observers.set(event, handler));
  t.after(() => freshness.disconnect());
  freshness.beforeOpen(); freshness.onReady();
  const client = await connect(sensitive('pending.approval'));
  approval('backlog');
  assert.deepEqual((await client.request(pendingList)).items, []);
  const signal = new AbortController();
  const done = Promise.withResolvers();
  const waiting = observers.get('approval/request')({ agent: state.agent, signal: signal.signal, callId: 'live', toolName: 'pwsh' }, () => {
    approval('live');
    return done.promise;
  });
  const [item] = (await client.request(pendingList)).items;
  assert.equal(item.callId, 'live');
  state.onInspect = () => signal.abort();
  await assert.rejects(client.request(decide(item)), denied);
  done.resolve('rejected');
  assert.equal(await waiting, 'rejected');
  assert.deepEqual(submitted, []);
});

test('M2 two authorized phones racing the same decision invoke the owner once', async t => {
  const { connect, state, approval, submitted } = withPending(t);
  const first = await connect(sensitive('pending.approval'));
  const second = await connect(sensitive('pending.approval'), { bindingId: 'other', connectionId: 'other' });
  approval();
  const [a] = (await first.request(pendingList)).items, [b] = (await second.request(pendingList)).items;
  const start = Promise.withResolvers(), done = Promise.withResolvers();
  state.onSubmit = () => { start.resolve(); return done.promise; };
  const active = first.request(decide(a));
  await start.promise;
  await assert.rejects(second.request(decide(b)));
  done.resolve();
  assert.equal((await active).settleState, 'submitted');
  assert.equal(submitted.length, 1);
});

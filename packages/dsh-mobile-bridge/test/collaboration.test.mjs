import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { Bridge } from '../src/bridge.ts';
import { collaborationMethods } from '../src/collaboration.ts';
import { WorkspaceService } from '../src/workspaces.ts';

const sessionId = 's1';
const target = { kind: 'task', tree: 'tree', task: 't1' };
const report = { id: 'report', policy: '[900000,4,4]', start: 100, end: 200, level: 0, source: 'model', children: [],
  summary: { progress: ['内容'], uncertainties: [], userActions: [] }, contextSeq: 42 };
function fixture({ mode = 'exclusive', owner = 'acc', actions = ['session.read', 'session.create'], maxBytes } = {}) {
  const cwd = realpathSync.native(process.cwd());
  const workspace = { id: 'w1', defaultEnvironmentId: 'e1', sessionIds: [sessionId] };
  const session = (id, parentSession) => {
    const values = { workingDirectory: cwd, workingDirectoryHost: null, environment: null };
    const meta = { seq: 2, error: false, registered: true };
    const data = { getState: key => Object.hasOwn(values, key) ? { value: values[key], meta } : undefined };
    return { id, header: { id, cwd, ...(parentSession && { origin: 'subagent', parentSession }) }, values, seq: 3, readonlyView: () => data };
  };
  const agent = { id: sessionId, session: session(sessionId), status: 'running' };
  const child = session('s2', sessionId);
  const task = { id: 't1', parent: null, title: '设计', description: '', note: '', details: '', status: 'active', priority: null,
    timeShare: 1, done: [1, 2], createdAt: 1, updatedAt: 2, history: [{ secret: true }] };
  const tree = { id: 'tree', title: '目标', description: '', createdAt: 1, tasks: [task] };
  const view = { trees: [tree], activeTreeId: 'tree', error: null, reports: [report], annotations: [] };
  const calls = [], edits = [], prompts = [], sends = [];
  let enabled = false;
  const services = {
    agentTeams: {
      isEnabled(a) { assert.equal(a, agent); return enabled; },
      async setEnabled(a, value) { assert.equal(a, agent); enabled = value; },
    },
    timeline: {
      stateOf(s) { assert.equal(s, agent.session); return { view, private: 'hidden' }; },
      available: () => true,
      async edit(request) {
        edits.push(request);
        const { action, id, target, text } = request;
        if (action === 'priority') { task.priority = request.priority; return { action }; }
        if (action === 'delivery') { view.annotations.find(n => n.id === id).control.delivery = request.delivery; return { action }; }
        const annotation = { id, target, text, createdAt: 10, reply: null };
        if (action === 'control') annotation.control = { action: request.intent, delivery: 'sending', outcome: null };
        view.annotations.push(annotation);
        return { action, annotation, dispatch: true };
      },
    },
    subagents: {
      rootOf: caller => caller,
      listDescendants: async () => [{ kind: 'child', id: 's2', parentId: sessionId, depth: 1, mode: 'continuable' }],
      prompt: async request => { sends.push(request); return { messageId: 'm1' }; },
    },
    workspaceRegistry: {
      list: () => [workspace], get: id => id === workspace.id ? workspace : undefined, archivedSessionIds: [],
      resolveBySession: id => id === sessionId ? workspace : undefined,
      environments: { mainDirectory: () => cwd, get: id => ({ id, resources: [{ kind: 'dir', path: cwd }] }) },
    },
    agents: new Map([[sessionId, agent]]),
    sessions: new Map([[sessionId, agent.session], [child.id, child]]),
    sessionQuery: { async observeSession(id) {
      const current = services.sessions.get(id);
      return { source: 'live', header: current.header, cursor: current.seq - 1, data: current.readonlyView(), [Symbol.dispose]() {} };
    } },
    sandboxPolicy: { resolve: ({ session }) => ({ workspaceRoot: cwd, sessionId: session?.id }) },
  };
  const controller = {
    list: async () => { calls.push('list'); return { items: [{ sessionId }] }; },
    resolveAgent: async () => { calls.push('resolve'); return { agent }; },
    prompt: async input => { prompts.push(input); return { accepted: true }; },
  };
  const host = { sessionController: controller, get: name => services[name] };
  const bridge = new Bridge(host, { outboundMaxBytes: maxBytes });
  bridge.store = { current: { version: 3 } };
  bridge.workspaces = new WorkspaceService(services.workspaceRegistry, undefined, { host });
  const policy = { mode, exclusiveOwnerAccountId: owner };
  bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: true }) }, authority: { effectivePolicy: () => policy },
    sessions: { listRevision: () => 'v1', versionFor: () => 'allowed' } };
  const principal = { accountId: 'acc' };
  const context = { mode, principal, actions };
  const caps = () => bridge.platformCapabilities(mode === 'shared', context);
  const connection = { platformPrincipal: principal, platformContext: context, platformAuthorization: { mode, principal },
    capturePublicationGuard: () => () => {}, signal: new AbortController().signal, negotiatedCapabilities: caps() };
  const rpc = (method, params = {}) => bridge.handleRequest(connection, { t: 'req', method, id: randomUUID(), args: { sessionId, ...params } });
  return { bridge, agent, controller, services, policy, caps, connection, calls, edits, prompts, sends, view, rpc };
}

test('collaboration capabilities require exclusive owner, actual services and negotiated permissions', async () => {
  for (const [options, expectedCode, expectedReason] of [
    [{ mode: 'shared' }, 'protocol/unknown-method', undefined],
    [{ owner: 'stranger' }, 'permission/denied', 'not-owner'],
    [{ actions: [] }, 'permission/denied', 'missing-permission'],
  ]) {
    const f = fixture(options);
    for (const method of collaborationMethods) {
      assert.ok(!f.caps().includes(method));
      f.connection.negotiatedCapabilities.push(method);
      const res = await f.rpc(method);
      assert.equal(res.ok, false);
      assert.equal(res.error.code, expectedCode);
      if (expectedReason) assert.equal(res.error.details?.reason, expectedReason);
    }
    assert.deepEqual(f.calls, []);
  }
  const f = fixture();
  for (const method of collaborationMethods) {
    assert.ok(f.caps().includes(method));
    assert.ok(!f.bridge.capabilities().includes(method));
  }
  f.services.timeline.edit = undefined;
  f.services.agentTeams.setEnabled = undefined;
  f.services.subagents.prompt = undefined;
  assert.deepEqual(f.caps().filter(c => collaborationMethods.includes(c)), ['session/timeline/get', 'session/timeline/overview/get', 'session/team/get']);
  f.connection.negotiatedCapabilities = [];
  const notNegotiated = await f.rpc('session/team/get');
  assert.equal(notNegotiated.error.code, 'protocol/unsupported-capability');
  assert.equal(notNegotiated.error.details?.reason, 'not-negotiated');
  assert.deepEqual(f.calls, []);
});

test('host/info intersects live collaboration availability with handshake negotiation', async () => {
  const f = fixture();
  // Start with no team write capability negotiated at handshake.
  f.connection.negotiatedCapabilities = ['session/team/get'];
  const info = await f.rpc('host/info');
  assert.equal(info.value.caps.includes('session/team/get'), true);
  assert.equal(info.value.caps.includes('session/team/update'), false);
  const denied = await f.rpc('session/team/update', { operationId: randomUUID(), enabled: true });
  assert.equal(denied.error.code, 'protocol/unsupported-capability');
  assert.equal(denied.error.details?.reason, 'not-negotiated');
  // Unloading agentTeams after handshake drops the cap from host/info and reports service-unavailable on call.
  delete f.services.agentTeams;
  const infoAfterUnload = await f.rpc('host/info');
  assert.equal(infoAfterUnload.value.caps.includes('session/team/get'), false);
  const unloaded = await f.rpc('session/team/get');
  assert.equal(unloaded.error.code, 'protocol/unsupported-capability');
  assert.equal(unloaded.error.details?.reason, 'service-unavailable');
});

test('session unavailability clears progress but missing services reject even previously negotiated reads', async () => {
  const f = fixture();
  f.services.timeline.available = () => false;
  const disabled = { sessionId, enabled: false, trees: [], activeTreeId: null, annotations: [], reports: [], error: null };
  assert.deepEqual((await f.rpc('session/timeline/get')).value, disabled);
  const update = { action: 'annotate', target, operationId: randomUUID(), text: '请确认' };
  assert.equal((await f.rpc('session/timeline/update', update)).ok, false);
  delete f.services.timeline;
  assert.equal(f.caps().includes('session/timeline/get'), false);
  f.calls.length = 0;
  assert.equal((await f.rpc('session/timeline/get')).error.code, 'protocol/unsupported-capability');
  assert.equal((await f.rpc('session/timeline/update', update)).ok, false);
  const scope = { authorize() {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal };
  const service = f.bridge.collaboration;
  await assert.rejects(service.request('session/timeline/get', { sessionId }, scope), { code: 'protocol/unsupported-capability' });
  await assert.rejects(service.readTimelineSummary({ sessionId }, scope), { code: 'capability/unavailable' });
  await assert.rejects(service.locateTimeline({ sessionId, binding: {} }, scope), { code: 'capability/unavailable' });
  delete f.services.agentTeams;
  await assert.rejects(service.request('session/team/get', { sessionId }, scope), { code: 'protocol/unsupported-capability' });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.edits, []);
});

test('invalid action, extra fields and missing operation identities never reach the host', async () => {
  const f = fixture();
  for (const params of [{ action: 'remove' }, { action: 'delivery' }, { action: 'priority', tree: 'tree', task: 't1', priority: 'P9' },
    { action: 'control', target: { kind: 'report', report: 'report' }, text: '停止', intent: 'pause' },
    { action: 'annotate', target, text: 'test', extra: true }]) {
    assert.equal((await f.rpc('session/timeline/update', { ...params, operationId: randomUUID() })).error.code, 'protocol/args-invalid');
  }
  assert.equal((await f.rpc('session/team/update', { enabled: true })).ok, false);
  assert.equal((await f.rpc('session/activity/send', { childSessionId: sessionId, operationId: randomUUID(), text: 'hi' })).ok, false);
  assert.deepEqual(f.calls, []);
});

test('timeline fits complete active tree and newest reports, without exposing host-only history or state', async () => {
  const f = fixture({ maxBytes: 2048 });
  f.view.reports = Array.from({ length: 100 }, (_, i) => ({ ...report, id: `r${i}` }));
  const { value } = await f.rpc('session/timeline/get');
  assert.equal(value.activeTreeId, 'tree');
  assert.equal(value.truncated, true);
  assert.equal(value.reports.at(-1).id, 'r99');
  assert.deepEqual(value.periodsMs, [900000, 3600000, 14400000]);
  assert.doesNotMatch(JSON.stringify(value), /history|private|contextSeq|policy/);
  assert.ok(Buffer.byteLength(JSON.stringify(value)) < 2048);
  f.view.trees[0].tasks[0].parent = 't1';
  assert.equal((await f.rpc('session/timeline/get')).ok, false);
});

test('home overview reads hot roots only, weights leaves and never resumes sessions or sends reports', async () => {
  const f = fixture({ actions: ['session.read'] });
  const method = 'session/timeline/overview/get';
  const read = args => f.bridge.handleRequest(f.connection, { t: 'req', method, id: randomUUID(), args });
  const sessionIds = [sessionId, 's2', 'cold', 'not-listed'];
  f.controller.list = async () => ({ items: [{ sessionId, running: true }, { sessionId: 's2', origin: 'subagent' }, { sessionId: 'cold' }] });
  const tree = f.view.trees[0];
  const task = tree.tasks[0];
  tree.tasks = [task, ...[20, 20, 24, 16, 20, 1000].map((timeShare, i) => ({ ...task, id: `c${i}`, parent: task.id,
    title: `步骤${i}`, done: [0, 1], timeShare, note: 'private', status: i < 3 ? 'done' : i === 5 ? 'retired' : 'active' }))];
  assert.deepEqual((await read({ sessionIds })).value, { items: [
    { sessionId, treeId: 'tree', status: 'active', step: '步骤3', progressBps: 6400, completed: 3, total: 5 },
  ] });
  tree.tasks = [{ ...task, done: [100, 100] }];
  assert.equal((await read({ sessionIds })).value.items[0].progressBps, 9999);
  tree.tasks[0].status = 'done';
  assert.deepEqual((await read({ sessionIds })).value.items, []);
  tree.tasks[0].status = 'paused';
  assert.equal((await read({ sessionIds })).value.items[0].status, 'paused');
  const access = f.bridge.platformPlane.sessions;
  access.versionFor = () => null;
  assert.deepEqual((await read({ sessionIds })).value.items, []);
  assert.equal((await f.rpc('session/timeline/get')).error.code, 'session/not-found');
  access.versionFor = () => 'allowed';
  const request = { t: 'req', method, id: randomUUID(), args: { sessionIds } };
  assert.equal((await f.bridge.handleRequest(f.connection, request)).value.items.length, 1);
  access.listRevision = () => 'v2';
  assert.throws(f.bridge.responseFences.get(request), { code: 'session/not-found' });
  f.services.workspaceRegistry.archivedSessionIds = [sessionId];
  assert.deepEqual((await read({ sessionIds })).value.items, []);
  f.services.workspaceRegistry.archivedSessionIds = [];
  f.services.timeline.available = () => false;
  assert.deepEqual((await read({ sessionIds })).value.items, []);
  assert.deepEqual(f.calls, []);
  assert.equal((await read({ sessionIds, botId: 'other' })).error.code, 'protocol/args-invalid');
  f.connection.negotiatedCapabilities = [method];
  assert.equal((await read({ sessionIds })).error.code, 'protocol/unsupported-capability');
  assert.equal((await f.rpc('host/info')).value.caps.includes(method), false);
});

test('Bot Timeline summary reuses the host projection and returns a full snapshot digest', async () => {
  const f = fixture();
  const value = await f.bridge.collaboration.readTimelineSummary({ sessionId, taskId: 'task_1', attemptId: 'attempt_1', treeId: 'tree' }, {
    authorize: () => {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal,
  });
  assert.deepEqual(value, {
    schemaVersion: 1, taskId: 'task_1', attemptId: 'attempt_1', sessionId, treeId: 'tree', title: '目标', status: 'active',
    completedUnits: 1, totalUnits: 2, weightedProgress: 5000, activeItems: ['t1'], pendingItems: [], pausedItems: [], blockedItems: [],
    recentResults: [], observedAt: value.observedAt, snapshotDigest: value.snapshotDigest, freshness: 'fresh', truncated: false,
  });
  assert.match(value.snapshotDigest, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(value), /history|private|contextSeq|policy/);
  await assert.rejects(() => f.bridge.collaboration.readTimelineSummary({ sessionId, taskId: 'task_1', attemptId: 'attempt_1', treeId: 'missing' }, {
    authorize: () => {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal,
  }), error => error.code === 'timeline/not-found');
});

test('Bot Timeline summary accepts attemptId at request level with a binding that follows the protocol contract', async () => {
  const f = fixture();
  const value = await f.bridge.collaboration.readTimelineSummary({
    sessionId, taskId: 'task_1', attemptId: 'attempt_1', treeId: 'tree',
    binding: {
      accountId: 'acc', nodeId: 'node', botId: 'bot', spaceId: 'space', threadId: 'thread',
      workspaceId: 'w1', sessionId, treeId: 'tree', grantEpoch: 1, policyRevision: 1, bindingRevision: 1,
    },
  }, { authorize: () => {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal });
  assert.equal(value.attemptId, 'attempt_1');
  await assert.rejects(() => f.bridge.collaboration.readTimelineSummary({
    sessionId, taskId: 'task_1', attemptId: 'attempt_1', treeId: 'tree',
    binding: {
      accountId: 'acc', nodeId: 'node', botId: 'bot', spaceId: 'space', threadId: 'thread',
      workspaceId: 'other', sessionId, treeId: 'tree', grantEpoch: 1, policyRevision: 1, bindingRevision: 1,
    },
  }, { authorize: () => {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal }), error => error.code === 'permission/denied');
});

test('Timeline summary excludes retired leaves from canonical progress', async () => {
  const f = fixture();
  f.view.trees[0].tasks.push({ id: 'retired', parent: null, title: '旧项', description: '', note: '', details: '', status: 'retired', priority: null, timeShare: 99, done: [0, 100], createdAt: 1, updatedAt: 2 });
  const value = await f.bridge.collaboration.readTimelineSummary({ sessionId, taskId: 'task_1', attemptId: 'attempt_1', treeId: 'tree' }, {
    authorize: () => {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal,
  });
  assert.equal(value.totalUnits, 2);
  assert.equal(value.weightedProgress, 5000);
});

test('Timeline summary normalizes unequal leaf shares like DSH measureAll', async () => {
  const f = fixture();
  f.view.trees[0].tasks[0].timeShare = 1;
  f.view.trees[0].tasks.push({ id: 't2', parent: null, title: '第二项', description: '', note: '', details: '', status: 'done', priority: null, timeShare: 2, done: [2, 2], createdAt: 1, updatedAt: 2 });
  const value = await f.bridge.collaboration.readTimelineSummary({ sessionId, taskId: 'task_1', attemptId: 'attempt_1', treeId: 'tree' }, {
    authorize: () => {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal,
  });
  assert.equal(value.weightedProgress, 8333);
});

test('RC1 Timeline normalizes each sibling group recursively and the digest includes parent weights', async () => {
  const f = fixture();
  const tree = f.view.trees[0];
  const task = tree.tasks[0];
  tree.tasks = [
    { ...task, id: 'group', timeShare: 3 },
    { ...task, id: 'finished', parent: 'group', status: 'done', done: [1, 1] },
    { ...task, id: 'retired', parent: 'group', status: 'retired', done: [0, 1], timeShare: 200 },
    { ...task, id: 'todo', status: 'pending', done: [0, 1] },
  ];
  const summary = () => f.bridge.collaboration.readTimelineSummary({ sessionId, taskId: 'task_1', attemptId: 'attempt_1', treeId: 'tree' }, {
    authorize() {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal,
  });
  const first = await summary();
  assert.equal(first.weightedProgress, 7500);
  assert.equal(first.status, 'pending');
  assert.equal(first.totalUnits, 2);
  tree.tasks[0].timeShare = 1;
  const second = await summary();
  assert.equal(second.weightedProgress, 5000);
  assert.notEqual(second.snapshotDigest, first.snapshotDigest);
  for (const weight of [0.5, 1e200]) {
    tree.tasks[0].timeShare = 3 * weight;
    tree.tasks[3].timeShare = weight;
    assert.equal((await summary()).weightedProgress, 7500);
  }
  tree.tasks[3].status = 'active';
  tree.tasks[3].done = [1, 1];
  assert.equal((await summary()).weightedProgress, 9999);
  tree.tasks[3].parent = 'todo';
  await assert.rejects(summary(), { code: 'internal/upstream-error' });
});

test('priority does not notify, control saves and steers with separate delivery and outcome', async () => {
  const f = fixture();
  const priority = { action: 'priority', tree: 'tree', task: 't1', priority: 'P0' };
  const { value } = await f.rpc('session/timeline/update', { operationId: randomUUID(), ...priority });
  assert.equal(value.trees[0].tasks[0].priority, 'P0');
  assert.deepEqual(f.edits, [{ sessionId, ...priority }]);
  assert.deepEqual(f.prompts, []);
  const operationId = randomUUID();
  const action = { operationId, action: 'control', target, intent: 'pause', text: '请暂停' };
  const control = await f.rpc('session/timeline/update', action);
  assert.equal(control.value.notification, 'accepted');
  assert.deepEqual(control.value.annotations[0].control, { action: 'pause', delivery: 'accepted', outcome: null });
  assert.equal(f.prompts[0].mode, 'steer');
  assert.ok(f.prompts[0].content[0].text.includes(operationId));
  assert.deepEqual(f.edits.at(-1), { action: 'delivery', sessionId, id: operationId, delivery: 'accepted' });
  await f.rpc('session/timeline/update', action);
  assert.equal(f.prompts.length, 1);
});

test('failed report notification keeps the saved discussion and never automatically resends', async () => {
  const f = fixture();
  f.agent.status = 'idle';
  f.controller.prompt = async input => { f.prompts.push(input); throw new Error('private'); };
  const action = { action: 'annotate', target: { kind: 'report', report: 'report' }, text: '细节', operationId: randomUUID() };
  const result = await f.rpc('session/timeline/update', action);
  assert.equal(result.value.notification, 'unknown');
  assert.equal(result.value.annotations[0].text, '细节');
  assert.equal(f.prompts[0].mode, 'queue');
  await f.rpc('session/timeline/update', action);
  assert.equal(f.prompts.length, 1);
  assert.equal((await f.rpc('session/timeline/update', { ...action, text: 'changed' })).error.code, 'session/request-id-conflict');
});

test('a concurrent duplicate saves and notifies once; replay includes later replies', async () => {
  const f = fixture();
  const action = { action: 'annotate', target, text: '请复核', operationId: randomUUID() };
  const send = () => f.rpc('session/timeline/update', action);
  const result = await Promise.all([send(), send()]);
  assert.ok(result.every(res => res.value.notification === 'accepted'));
  f.view.annotations[0].reply = { text: '已确认', createdAt: 11 };
  assert.equal((await send()).value.annotations[0].reply.text, '已确认');
  assert.equal(f.edits.length, 1);
  assert.equal(f.prompts.length, 1);
});

function blankRoot() {
  const f = fixture();
  f.agent.status = 'idle';
  f.controller.list = async () => ({ items: [{ sessionId, blank: true, agentAvailable: f.services.agents.has(sessionId) }] });
  return f;
}

test('only Team can address a blank root, including when RC1 resumes a cold session', async () => {
  const f = blankRoot();
  const { agents, sessions, sessionQuery } = f.services;
  agents.clear();
  sessions.delete(sessionId);
  const observe = sessionQuery.observeSession;
  sessionQuery.observeSession = async id => sessions.has(id) ? observe(id) : {
    source: 'prepared', header: f.agent.session.header, cursor: 2, data: f.agent.session.readonlyView(), [Symbol.dispose]() {},
  };
  f.controller.resolveAgent = async id => {
    f.calls.push('resolve');
    sessions.set(id, f.agent.session);
    agents.set(id, f.agent);
    return { agent: f.agent };
  };
  assert.equal((await f.rpc('session/timeline/get')).error.code, 'session/not-found');
  assert.equal((await f.rpc('session/timeline/update', { operationId: randomUUID(), action: 'annotate', target, text: '讨论' })).error.code, 'session/not-found');
  assert.equal((await f.rpc('session/activity/send', { operationId: randomUUID(), childSessionId: 's2', text: '继续' })).error.code, 'session/not-found');
  assert.deepEqual(f.calls, []);
  assert.deepEqual((await f.rpc('session/team/get')).value, { sessionId, enabled: false });
  agents.clear();
  sessions.delete(sessionId);
  const update = { operationId: randomUUID(), enabled: true };
  assert.deepEqual((await f.rpc('session/team/update', update)).value, { sessionId, enabled: true });
  assert.deepEqual((await f.rpc('session/team/get')).value, { sessionId, enabled: true });
});

test('blank Team rejects hidden, archived, delegated, remote, revoked and forged targets before accessing Team', async () => {
  for (const method of ['session/team/get', 'session/team/update']) {
    for (const [code, change] of [
      ['session/not-found', f => { f.controller.list = async () => ({ items: [] }); }],
      ['session/not-found', f => { f.services.workspaceRegistry.archivedSessionIds.push(sessionId); }],
      ['session/not-found', f => { f.controller.list = async () => ({ items: [{ sessionId, origin: 'subagent', blank: true }] }); }],
      ['session/not-found', f => { f.controller.list = async () => ({ items: [{ sessionId, origin: 'side', blank: true }] }); }],
      ['session/not-found', f => { f.services.subagents.rootOf = () => ({ ...f.agent }); }],
      ['permission/denied', f => { f.agent.session.header.origin = 'subagent'; }],
      ['permission/denied', f => { f.agent.session.values.workingDirectoryHost = { id: 'remote' }; }],
      ['permission/denied', f => { f.controller.resolveAgent = async () => { f.policy.exclusiveOwnerAccountId = 'other'; return { agent: f.agent }; }; }],
      ['session/not-found', f => { f.controller.resolveAgent = async () => ({ agent: { ...f.agent } }); }],
      ['session/not-found', f => { f.agent.session = { ...f.agent.session }; }],
    ]) {
      const f = blankRoot();
      const accessed = [];
      f.services.agentTeams = { isEnabled() { accessed.push('read'); return false; }, async setEnabled() { accessed.push('write'); } };
      change(f);
      const res = await f.rpc(method, method.endsWith('/get') ? {} : { operationId: randomUUID(), enabled: true });
      assert.equal(res.error?.code, code, `${method} ${change}`);
      assert.deepEqual(accessed, []);
    }
  }
});

test('blank Team does not read back from a replaced Agent after an asynchronous write', async () => {
  for (const failed of [false, true]) {
    const f = blankRoot();
    let reads = 0;
    f.services.agentTeams.isEnabled = () => { reads++; return true; };
    f.services.agentTeams.setEnabled = async () => {
      f.services.agents.set(sessionId, { ...f.agent });
      if (failed) throw new Error('flush failed');
    };
    const res = await f.rpc('session/team/update', { operationId: randomUUID(), enabled: true });
    assert.equal(res.error?.code, 'session/not-found');
    assert.equal(reads, 0);
  }
});

test('team writes use the resolved root and recheck authority on either side of asynchronous work', async () => {
  const f = fixture();
  f.services.agentTeams.defaultEnabled = { get: () => false, set: () => assert.fail('must not change defaults for new roots') };
  assert.deepEqual((await f.rpc('session/team/get')).value, { sessionId, enabled: false });
  const update = (enabled = true) => f.rpc('session/team/update', { operationId: randomUUID(), enabled });
  assert.deepEqual((await update(true)).value, { sessionId, enabled: true });
  assert.equal(f.services.agentTeams.defaultEnabled.get(), false);
  f.services.agentTeams.setEnabled = async () => { throw new Error('path'); };
  const unknown = await update(true);
  assert.equal(unknown.error.code, 'operation/unknown');
  assert.equal(unknown.error.details?.reason, 'state-applied-with-error');
  assert.equal(unknown.error.details?.observedEnabled, true);
  assert.equal(unknown.error.details?.requestedEnabled, true);
  assert.doesNotMatch(JSON.stringify(unknown.error), /path/);
  const busyErr = await update(false);
  assert.equal(busyErr.error.code, 'operation/unknown');
  assert.equal(busyErr.error.details?.reason, 'host-error');
  assert.equal(busyErr.error.details?.observedEnabled, true);
  f.services.agentTeams.setEnabled = async () => { throw Object.assign(new Error('busy'), { code: 'session/agent-busy' }); };
  const hostRejected = await update(false);
  assert.equal(hostRejected.error.code, 'session/agent-busy');
  assert.equal(hostRejected.error.details?.reason, 'host-rejected');
  assert.equal(hostRejected.error.details?.upstreamCode, 'session/agent-busy');
  assert.equal(hostRejected.error.details?.observedEnabled, true);
  f.services.agentTeams.setEnabled = async () => { throw Object.assign(new Error('db fail'), { code: 'SQLITE_READONLY' }); };
  const storageRejected = await update(false);
  assert.equal(storageRejected.error.code, 'control/operation-failed');
  assert.equal(storageRejected.error.details?.reason, 'host-rejected');
  assert.equal(storageRejected.error.details?.upstreamCode, 'SQLITE_READONLY');
  // Silent no-op returns actual host state so the client reconciles.
  f.services.agentTeams.setEnabled = async () => {};
  assert.deepEqual((await update(false)).value, { sessionId, enabled: true });
  // Non-boolean readback reports invalid-readback.
  f.services.agentTeams.isEnabled = () => 'yes';
  const badReadback = await f.rpc('session/team/get');
  assert.equal(badReadback.error.code, 'control/operation-failed');
  assert.equal(badReadback.error.details?.reason, 'invalid-readback');
  f.controller.resolveAgent = async () => { f.policy.exclusiveOwnerAccountId = 'other'; return { agent: f.agent }; };
  const ownerLost = await update(false);
  assert.equal(ownerLost.error.code, 'permission/denied');
  assert.equal(ownerLost.error.details?.reason, 'not-owner');
});

test('simultaneous child sends share a receipt; hidden, archived or mismatched targets cannot send', async () => {
  const f = fixture();
  const action = { operationId: randomUUID(), childSessionId: 's2', text: '继续' };
  const send = params => f.rpc('session/activity/send', { ...action, ...params });
  const values = await Promise.all([send(), send()]);
  assert.equal(f.sends.length, 1);
  assert.deepEqual(values[0].value, { sessionId, childSessionId: 's2', messageId: 'm1' });
  assert.deepEqual(values[0].value, values[1].value);
  assert.equal((await send({ text: '换内容' })).error.code, 'session/request-id-conflict');
  f.bridge.workspaces.archivedSessionIds = () => ['s2'];
  assert.equal((await send()).error.code, 'activity/not-owned');
  f.controller.list = async () => ({ items: [{ sessionId, origin: 'subagent' }] });
  assert.equal((await send()).error.code, 'session/not-found');
  assert.equal(f.sends.length, 1);
});

test('a child on another host cannot receive a direct prompt even when its root is local', async () => {
  const f = fixture();
  const child = f.services.sessions.get('s2');
  child.values.workingDirectoryHost = { id: 'remote', cwd: child.header.cwd };
  const result = await f.rpc('session/activity/send', { operationId: randomUUID(), childSessionId: 's2', text: '继续' });
  assert.equal(result.error.code, 'permission/denied');
  assert.deepEqual(f.sends, []);
});

test('locateTimeline returns the host activeTreeId and fails closed on workspace mismatch', async () => {
  const f = fixture();
  const baseBinding = {
    accountId: 'acc', nodeId: 'node', botId: 'bot', spaceId: 'space', threadId: 'thread',
    hostId: 'host', workspaceId: 'w1', sessionId, grantEpoch: 1, policyRevision: 1, bindingRevision: 1,
  };
  const scope = { authorize() {}, archived: () => false, accountId: 'acc', signal: new AbortController().signal };
  const located = await f.bridge.collaboration.locateTimeline({ sessionId, binding: baseBinding }, scope);
  assert.deepEqual(located, { schemaVersion: 1, sessionId, activeTreeId: 'tree', treeIds: ['tree'] });
  f.view.activeTreeId = null;
  const emptyActive = await f.bridge.collaboration.locateTimeline({ sessionId, binding: baseBinding }, scope);
  assert.deepEqual(emptyActive, { schemaVersion: 1, sessionId, activeTreeId: null, treeIds: ['tree'] });
  await assert.rejects(
    () => f.bridge.collaboration.locateTimeline({ sessionId, binding: { ...baseBinding, workspaceId: 'w-other' } }, scope),
    error => error.code === 'permission/denied',
  );
  f.controller.resolveAgent = async () => {
    f.services.workspaceRegistry.resolveBySession = () => ({ id: 'w-other' });
    return { agent: f.agent };
  };
  await assert.rejects(f.bridge.collaboration.locateTimeline({ sessionId, binding: baseBinding }, scope), { code: 'permission/denied' });
});

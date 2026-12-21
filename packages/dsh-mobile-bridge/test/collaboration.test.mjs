import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Bridge } from '../src/bridge.ts';
import { collaborationMethods } from '../src/collaboration.ts';

const sessionId = 's1';
const target = { kind: 'task', tree: 'tree', task: 't1' };
const report = { id: 'report', policy: '[900000,4,4]', start: 100, end: 200, level: 0, source: 'model', children: [],
  summary: { progress: ['内容'], uncertainties: [], userActions: [] }, contextSeq: 42 };
function fixture({ mode = 'exclusive', owner = 'acc', actions = ['session.read', 'session.create'], maxBytes } = {}) {
  const agent = { session: { id: sessionId }, status: 'running' };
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
      listDescendants: async () => [{ kind: 'child', id: 's2', parentId: sessionId, depth: 1, mode: 'continuable' }],
      prompt: async request => { sends.push(request); return { messageId: 'm1' }; },
    },
    workspaceRegistry: { list: () => [{ id: 'w1', sessionIds: [sessionId] }] },
  };
  const controller = {
    list: async () => { calls.push('list'); return { items: [{ sessionId, workspaceId: 'w1' }] }; },
    resolveAgent: async () => { calls.push('resolve'); return { agent }; },
    prompt: async input => { prompts.push(input); return { accepted: true }; },
  };
  const bridge = new Bridge({ sessionController: controller, get: name => services[name] }, { outboundMaxBytes: maxBytes });
  bridge.store = { current: { version: 3 } };
  const policy = { mode, exclusiveOwnerAccountId: owner };
  bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: true }) }, authority: { effectivePolicy: () => policy } };
  const principal = { accountId: 'acc' };
  const context = { mode, principal, actions };
  const caps = () => bridge.platformCapabilities(mode === 'shared', context);
  const connection = { platformPrincipal: principal, platformContext: context, platformAuthorization: { mode },
    capturePublicationGuard: () => () => {}, signal: new AbortController().signal, negotiatedCapabilities: caps() };
  const rpc = (method, params = {}) => bridge.handleRequest(connection, { t: 'req', method, id: randomUUID(), args: { sessionId, ...params } });
  return { bridge, agent, controller, services, policy, caps, connection, calls, edits, prompts, sends, view, rpc };
}

test('collaboration capabilities require exclusive owner, actual services and negotiated permissions', async () => {
  for (const options of [{ mode: 'shared' }, { owner: 'stranger' }, { actions: [] }]) {
    const f = fixture(options);
    for (const method of collaborationMethods) {
      assert.ok(!f.caps().includes(method));
      f.connection.negotiatedCapabilities.push(method);
      assert.equal((await f.rpc(method)).ok, false);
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
  assert.deepEqual(f.caps().filter(c => collaborationMethods.includes(c)), ['session/timeline/get', 'session/team/get']);
  f.connection.negotiatedCapabilities = [];
  assert.equal((await f.rpc('session/team/get')).error.code, 'protocol/unsupported-capability');
  assert.deepEqual(f.calls, []);
});

test('session availability and live unload clear progress on already-negotiated reads', async () => {
  const f = fixture();
  f.services.timeline.available = () => false;
  const disabled = { sessionId, enabled: false, trees: [], activeTreeId: null, annotations: [], reports: [], error: null };
  assert.deepEqual((await f.rpc('session/timeline/get')).value, disabled);
  const update = { action: 'annotate', target, operationId: randomUUID(), text: '请确认' };
  assert.equal((await f.rpc('session/timeline/update', update)).ok, false);
  delete f.services.timeline;
  assert.equal(f.caps().includes('session/timeline/get'), false);
  assert.deepEqual((await f.rpc('session/timeline/get')).value, disabled);
  assert.equal((await f.rpc('session/timeline/update', update)).ok, false);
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

test('team writes use the resolved root and recheck authority on either side of asynchronous work', async () => {
  const f = fixture();
  assert.deepEqual((await f.rpc('session/team/get')).value, { sessionId, enabled: false });
  const update = () => f.rpc('session/team/update', { operationId: randomUUID(), enabled: true });
  assert.deepEqual((await update()).value, { sessionId, enabled: true });
  f.services.agentTeams.setEnabled = async () => { throw new Error('path'); };
  assert.equal((await update()).error.code, 'operation/unknown');
  f.controller.resolveAgent = async () => { f.policy.exclusiveOwnerAccountId = 'other'; return { agent: f.agent }; };
  assert.equal((await update()).error.code, 'protocol/unsupported-capability');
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
  f.bridge.workspaces = { archivedSessionIds: () => ['s2'] };
  assert.equal((await send()).error.code, 'activity/not-owned');
  f.controller.list = async () => ({ items: [{ sessionId, origin: 'subagent' }] });
  assert.equal((await send()).error.code, 'session/not-found');
  assert.equal(f.sends.length, 1);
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
});

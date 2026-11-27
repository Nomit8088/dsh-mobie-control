import test from 'node:test';
import assert from 'node:assert/strict';
import { Bridge } from '../src/bridge.ts';
import { SessionService } from '../src/sessions.ts';
import { BridgeError, CAP_PLUGIN_INTERACTIONS, SCHEDULE_CAPABILITIES } from '@dsh-mobile/protocol';

const record = { id: 'task1', kind: 'every', title: 'Check', prompt: 'Check service', scheduledAt: '2026-11-05T10:00:00.000Z', everySeconds: 60 };
const cas = { sessionId: 's1', id: record.id, expected: record, expectedStatus: 'active' };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const turn = () => new Promise(setImmediate);

// Drive the real Bridge request/capability/close seams with a v3 platformMode
// connection selected by an authenticated transport. Only network IO is replaced.
class FakeTransport {
  connections = [];
  generationCounter = 0;
  constructor(bridge, getAdmit) {
    this.bridge = bridge;
    this.getAdmit = getAdmit;
  }
  readyConnections() { return this.connections.filter(c => c.state === 'ready'); }
  activeConnectionsForBinding(id) { return this.connections.filter(c => c.bindingId === id); }
  activeConnectionsForDevice(id) { return this.connections.filter(c => c.deviceId === id); }
  connect(caps = this.bridge.capabilities()) {
    const generation = ++this.generationCounter;
    const connection = {
      id: `c${this.connections.length + 1}`,
      deviceId: 'd1',
      bindingId: 'b1',
      authEpoch: 1,
      generation,
      state: 'ready',
      platformMode: true,
      platformPrincipal: { accountId: 'acc_1', hostId: 'host', deviceId: 'd1', bindingId: 'b1', registrationId: 'r1', loginSessionId: 'ls_1' },
      platformAuthorization: { mode: 'exclusive', principal: { accountId: 'acc_1', registrationId: 'r1' } },
      negotiatedCapabilities: caps,
      sent: [],
      capturePublicationGuard: () => {
        const expectedGen = connection.generation;
        return () => {
          if (connection.state !== 'ready' || !this.connections.includes(connection) || connection.generation !== expectedGen) {
            throw new BridgeError('protocol/not-authenticated');
          }
          const decision = this.getAdmit();
          if (!decision.admit) {
            throw new BridgeError(decision.code);
          }
        };
      },
      send(frame) { this.sent.push(frame); },
      close: () => this.disconnect(connection),
    };
    this.connections.push(connection);
    return connection;
  }
  disconnect(connection) {
    connection.state = 'closed';
    this.bridge.onConnectionClosed(connection, 1000, 'test close');
  }
  async request(connection, method, args = {}) {
    const response = await this.bridge.handleRequest(connection, { t: 'req', id: `request-${method}`, method, args });
    if (connection.state === 'ready') connection.send(response);
    return response;
  }
  async stop() { for (const c of this.readyConnections()) this.disconnect(c); }
}

function harness(t, options = {}) {
  const calls = [], providers = new Map(), disposers = [], agent = {}, rows = [{ sessionId: 's1', blank: false }];
  let admit = { admit: true };
  const controller = {
    resolveAgent: async id => id === 's1' ? { agent } : { error: { code: 'not_found' } },
    list: async () => ({ items: structuredClone(rows) }),
  };
  const host = {
    capabilities: () => ({ version: 1, pause: true, resume: true, run: true }),
    catalog: () => { calls.push(['catalog']); return [{ ...record, sessionId: 's1', status: 'active' }]; },
    history: args => { calls.push(['history', args]); return { id: record.id, records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { days: 30, records: 200 } }; },
    update: args => { calls.push(['update', args]); return { id: record.id, updated: true, record: { ...record, title: args.title } }; },
    delete: args => { calls.push(['delete', args]); return { id: record.id, deleted: true }; },
    pause: args => { calls.push(['pause', args]); return { id: record.id, changed: true, record, status: 'paused' }; },
    resume: args => { calls.push(['resume', args]); return { id: record.id, changed: true, record, status: 'active' }; },
    run: args => { calls.push(['run', args]); return { id: record.id, requestId: args.requestId, outcome: 'unknown' }; },
  };
  const ctx = {
    sessionController: controller,
    get: name => name === 'schedule' && options.schedule !== false ? host : providers.get(name),
    logger: { info() {}, warn() {}, error() {} },
    provide: options.provide === false ? undefined : (name, value) => {
      assert.equal(name, 'mobileInteractions');
      providers.set(name, value);
      return () => providers.delete(name);
    },
  };
  const bridge = new Bridge(ctx, { dataDir: '.tmp/unused-interaction-integration' });
  bridge.store = { current: { devices: { d1: { deviceId: 'd1' } }, bindings: {} }, mutate: async action => action(bridge.store.current) };
  bridge.platformPlane = { admission: { recheckConnection: () => admit }, async stop() {} };
  bridge.sessions = new SessionService(controller);
  bridge.initializePluginInteractions();
  const transport = new FakeTransport(bridge, () => admit);
  bridge.transport = transport;
  const connection = transport.connect();
  const caller = { effect: effect => { const dispose = effect(); disposers.push(dispose); return dispose; } };
  const register = (invoke = () => [{ type: 'insert', text: 'draft' }]) => providers.get('mobileInteractions').register(caller,
    { sessionId: 's1', pluginId: 'example.plugin', title: 'Example', actions: [{ id: 'tap', label: 'Tap' }], invoke });
  const rpc = (method, args = {}, c = connection) => transport.request(c, method, args);
  const card = async () => { const response = await rpc('plugin/interactions/list', { sessionId: 's1' }); assert.equal(response.ok, true, JSON.stringify(response)); return response.value.views[0]; };
  const invokeArgs = view => ({ sessionId: 's1', viewId: view.viewId, token: view.token, actionId: view.actions[0].actionId, requestId: 'stable-request-1' });
  t.after(async () => { for (const d of disposers) d(); await bridge.stop(); });
  return {
    bridge, controller, host, ctx, providers, connection, transport, rpc, calls, rows, register, card, invokeArgs,
    deny: (code) => { admit = { admit: false, code }; },
    allow: () => { admit = { admit: true }; },
  };
}

test('actual Bridge advertises live supported capabilities and registers a usable Cordis plugin service', async t => {
  const h = harness(t); h.register();
  const info = await h.rpc('host/info');
  assert.equal(info.ok, true);
  for (const cap of [...SCHEDULE_CAPABILITIES, CAP_PLUGIN_INTERACTIONS]) assert.ok(info.value.caps.includes(cap));
  const view = await h.card();
  const result = await h.rpc('plugin/interactions/invoke', h.invokeArgs(view));
  assert.deepEqual(result.value, { status: 'completed', effects: [{ type: 'insert', text: 'draft' }] });
  assert.deepEqual((await h.rpc('plugin/interactions/invoke', h.invokeArgs(view))).value, result.value);
  await h.bridge.stop(); assert.equal(h.providers.has('mobileInteractions'), false);
});

test('actual Bridge routes all eight schedule verbs to Host adapters with original session and request ID', async t => {
  const h = harness(t);
  for (const [method, args] of [ ['catalog', {}], ['get', { sessionId: 's1', id: record.id }], ['history', { sessionId: 's1', id: record.id }],
    ['update', { ...cas, title: 'Changed' }], ['delete', cas], ['pause', cas], ['resume', { ...cas, expectedStatus: 'paused' }], ['run', { ...cas, requestId: 'run-once' }] ]) {
    const response = await h.rpc(`schedule/${method}`, args); assert.equal(response.ok, true, JSON.stringify(response));
  }
  assert.deepEqual(h.calls.map(([kind]) => kind), ['catalog', 'catalog', 'history', 'update', 'delete', 'pause', 'resume', 'run']);
  assert.deepEqual(h.calls.at(-1)[1], { ...cas, requestId: 'run-once' });
  assert.equal(h.calls.filter(([kind]) => kind === 'run').length, 1);
});

test('capability support is conditional and each of eleven methods refuses unnegotiated calls', async t => {
  const h = harness(t); h.register(); const originalCaps = h.connection.negotiatedCapabilities;
  h.connection.negotiatedCapabilities = [];
  for (const method of ['schedule/catalog', 'schedule/get', 'schedule/history', 'schedule/update', 'schedule/delete', 'schedule/pause', 'schedule/resume', 'schedule/run',
    'plugin/interactions/list', 'plugin/interactions/invoke', 'plugin/interactions/cancel']) {
    const viewArgs = { sessionId: 's1', viewId: 'x'.repeat(32), token: 'y'.repeat(32), actionId: 'z'.repeat(32), requestId: 'request-1' };
    const args = method.endsWith('/list') ? { sessionId: 's1' } : method.endsWith('/cancel') ? { sessionId: 's1', viewId: viewArgs.viewId, token: viewArgs.token } : viewArgs;
    assert.equal((await h.rpc(method, args)).error.code, 'protocol/unsupported-capability', method);
  }
  assert.equal(h.calls.length, 0);
  h.connection.negotiatedCapabilities = originalCaps;
  h.host.capabilities = () => ({ version: 2 });
  assert.equal(h.bridge.capabilities().includes('schedule/run'), false);
  assert.equal((await h.rpc('schedule/run', { ...cas, requestId: 'run-1' })).error.code, 'protocol/unsupported-capability');
  const noServices = harness(t, { schedule: false, provide: false });
  for (const cap of [...SCHEDULE_CAPABILITIES, CAP_PLUGIN_INTERACTIONS]) assert.equal(noServices.bridge.capabilities().includes(cap), false);
});

test('revoked or denied platform admission refuses schedules and plugin interactions', async t => {
  const h = harness(t);
  h.deny('auth/role-forbidden');
  assert.equal((await h.rpc('schedule/catalog')).error.code, 'auth/role-forbidden');
  for (const method of ['schedule/update', 'schedule/delete', 'schedule/pause', 'schedule/resume', 'schedule/run'])
    assert.equal((await h.rpc(method, { ...cas, title: 'Changed', requestId: 'run-1' })).error.code, 'auth/role-forbidden');
  assert.equal((await h.rpc('plugin/interactions/list', { sessionId: 's1' })).error.code, 'auth/role-forbidden');
  assert.equal(h.calls.length, 0);
});

for (const [label, invalidate, code] of [
  ['replaced connection', h => { h.transport.connections = []; h.transport.connect(); }, 'protocol/not-authenticated'],
  ['generation changed', h => h.connection.generation++, 'protocol/not-authenticated'],
  ['binding revoked', h => { h.deny('auth/binding-revoked'); }, 'auth/binding-revoked'],
  ['role removed', h => { h.deny('auth/role-forbidden'); }, 'auth/role-forbidden'],
  ['certificate expired', h => { h.deny('auth/expired'); }, 'auth/expired'],
]) test(`schedule mutation cannot deliver success after ${label} during Host await`, async t => {
  const h = harness(t), d = deferred(); let calls = 0;
  h.host.run = () => { calls++; return d.promise; };
  const pending = h.rpc('schedule/run', { ...cas, requestId: 'run-stable' }); await turn();
  invalidate(h); d.resolve({ id: record.id, requestId: 'run-stable', outcome: 'accepted', messageId: 'message-1', deliveredAt: '2026-11-05T10:00:01.000Z' });
  const response = await pending; assert.equal(response.ok, false); assert.equal(response.error.code, code); assert.equal(calls, 1);
});

test('disconnect aborts pending plugin signal, drops eventual effect and cannot transfer a lease to a new connection', async t => {
  const h = harness(t), d = deferred(), entered = deferred(); let signal, calls = 0;
  h.register((_input, event) => { calls++; signal = event.signal; entered.resolve(); return d.promise; });
  const view = await h.card(), args = h.invokeArgs(view), pending = h.rpc('plugin/interactions/invoke', args); await entered.promise;
  h.transport.disconnect(h.connection); const fresh = h.transport.connect();
  assert.equal(signal.aborted, true); d.resolve([{ type: 'insert', text: 'late' }]);
  const response = await pending; assert.equal(response.ok, false);
  assert.equal(h.connection.sent.some(frame => frame.ok && frame.value?.effects), false);
  assert.equal((await h.rpc('plugin/interactions/invoke', args, fresh)).error.code, 'plugin/view-expired'); assert.equal(calls, 1);
});

for (const stage of ['resolve', 'list']) test(`connection authority is checked after asynchronous ${stage} before any plugin dispatch`, async t => {
  const h = harness(t), d = deferred(); let calls = 0;
  h.register(() => { calls++; return []; }); const view = await h.card();
  if (stage === 'resolve') h.controller.resolveAgent = () => d.promise; else h.controller.list = () => d.promise;
  const pending = h.rpc('plugin/interactions/invoke', h.invokeArgs(view)); await turn(); h.deny('auth/role-forbidden');
  d.resolve(stage === 'resolve' ? { agent: {} } : { items: h.rows });
  assert.equal((await pending).error.code, 'auth/role-forbidden'); assert.equal(calls, 0);
});

for (const kind of ['deleted', 'hidden', 'archived', 'replaced']) test(`plugin completion cannot release effects after session becomes ${kind}`, async t => {
  const h = harness(t), d = deferred(), entered = deferred(); let calls = 0;
  h.register(() => { calls++; entered.resolve(); return d.promise; });
  const view = await h.card(), args = h.invokeArgs(view), pending = h.rpc('plugin/interactions/invoke', args); await entered.promise;
  if (kind === 'deleted') h.controller.resolveAgent = async () => ({ error: { code: 'not_found' } });
  if (kind === 'hidden') h.rows.length = 0;
  if (kind === 'archived') h.bridge.workspaces = { archivedSessionIds: () => ['s1'] };
  if (kind === 'replaced') h.controller.resolveAgent = async () => ({ agent: {} });
  d.resolve([{ type: 'copy', text: 'late' }]); assert.equal((await pending).error.code, 'session/not-found'); assert.equal(calls, 1);
});

test('cancel dispatch retires the card and aborts its pending provider without replay', async t => {
  const h = harness(t), d = deferred(), entered = deferred(); let signal;
  h.register((_input, event) => { signal = event.signal; entered.resolve(); return d.promise; });
  const view = await h.card(), args = h.invokeArgs(view), pending = h.rpc('plugin/interactions/invoke', args); await entered.promise;
  assert.deepEqual((await h.rpc('plugin/interactions/cancel', { sessionId: args.sessionId, viewId: args.viewId, token: args.token })).value, { cancelled: true });
  assert.equal(signal.aborted, true); d.resolve([{ type: 'copy', text: 'late' }]); assert.equal((await pending).ok, false);
});

test('session archive dispatch revokes a pending plugin lease before waiting for the Host archive', async t => {
  const h = harness(t), d = deferred(), entered = deferred(); let signal;
  h.register((_input, event) => { signal = event.signal; entered.resolve(); return d.promise; });
  const view = await h.card(), pending = h.rpc('plugin/interactions/invoke', h.invokeArgs(view)); await entered.promise;
  h.bridge.workspaces = { available: true, archiveSession: async () => ({ archived: true }) };
  assert.equal((await h.rpc('session/archive', { sessionId: 's1' })).ok, true); assert.equal(signal.aborted, true);
  d.resolve([]); assert.equal((await pending).ok, false);
});

for (const [label, invalidate, code] of [
  ['epoch', h => h.deny('auth/epoch-mismatch'), 'auth/epoch-mismatch'],
  ['role', h => h.deny('auth/role-forbidden'), 'auth/role-forbidden'],
  ['certificate', h => h.deny('auth/expired'), 'auth/expired'],
]) test(`plugin result rechecks ${label} after the provider await`, async t => {
  const h = harness(t), d = deferred(), entered = deferred();
  h.register(() => { entered.resolve(); return d.promise; });
  const view = await h.card(), pending = h.rpc('plugin/interactions/invoke', h.invokeArgs(view)); await entered.promise;
  invalidate(h); d.resolve([{ type: 'insert', text: 'late' }]);
  const response = await pending; assert.equal(response.ok, false); assert.equal(response.error.code, code);
});

test('agent identity replacement between list and invoke invalidates the old card before dispatch', async t => {
  const h = harness(t); let calls = 0; h.register(() => { calls++; return []; });
  const view = await h.card(); h.controller.resolveAgent = async () => ({ agent: {} });
  assert.equal((await h.rpc('plugin/interactions/invoke', h.invokeArgs(view))).error.code, 'session/not-found');
  assert.equal(calls, 0);
});

test('connection revocation aborts plugin work cleanly', async t => {
  const h = harness(t), d = deferred(), entered = deferred(); let signal;
  h.register((_input, event) => { signal = event.signal; entered.resolve(); return d.promise; });
  const view = await h.card(), pending = h.rpc('plugin/interactions/invoke', h.invokeArgs(view)); await entered.promise;
  h.deny('auth/binding-revoked');
  h.bridge.pluginInteractions.revokeConnection(h.connection);
  assert.equal(signal.aborted, true);
  d.resolve([{ type: 'toast', text: 'late' }]); assert.equal((await pending).ok, false);
});

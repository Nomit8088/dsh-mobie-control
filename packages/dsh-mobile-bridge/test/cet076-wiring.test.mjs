import assert from 'node:assert/strict';
import test from 'node:test';
import { Bridge } from '../src/bridge.ts';
import { FileService } from '../src/files.ts';
import { NotificationService } from '../src/notifications.ts';

function fixture() {
  const listeners = new Map();
  const bridge = new Bridge({ sessionController: {events() {}}, get() {}, on: (key, fn) => listeners.set(key, fn) }, {});
  bridge.store = { current: {} };
  bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: true }) } };
  const connection = { id: 'test', generation: 3, deviceId: 'phone', bindingId: 'bind',
    platformPrincipal: { accountId: 'owner' }, platformAuthorization: { mode: 'exclusive' },
    negotiatedCapabilities: ['session/search', 'session/history', 'file'], capturePublicationGuard: () => () => {} };
  const invoke = (method, args) => bridge.handleRequest(connection, { id: 'r', method, args });
  return { bridge, connection, invoke, listeners };
}

test('only the mobile latest sentinel omits the host cut and internal cursor stays private', async () => {
  const { bridge, invoke } = fixture();
  const cuts = [];
  bridge.sessions = { async page(request) { cuts.push(request.throughSeq); return { cursor: 4, records: [], hasMore: false }; } };
  for (const throughSeq of [Number.MAX_SAFE_INTEGER, 4]) {
    const response = await invoke('session/history', { sessionId: 'a', throughSeq });
    assert.deepEqual(response.value, { records: [], hasMore: false });
  }
  assert.deepEqual(cuts, [undefined, 4]);
  await invoke('session/history', { sessionId: 'a', throughSeq: Number.MAX_SAFE_INTEGER, beforeSeq: 3 });
  assert.equal(cuts[2], Number.MAX_SAFE_INTEGER);
});

test('an unnegotiated read does not reach history or the local environment', async () => {
  const { bridge, connection, invoke } = fixture();
  connection.negotiatedCapabilities = [];
  let calls = 0;
  bridge.sessions = { async page() { calls++; return { records:[], hasMore:false }; } };
  bridge.workspaces = { available:true, captureSessionEnvironment() { calls++; throw new Error('unexpected'); } };
  for (const method of ['session/history','workspace/tree','workspace/git-diff/summary','session/turn-diff/summary']) {
    assert.equal((await invoke(method,{sessionId:'a',throughSeq:1})).error?.code,'protocol/unsupported-capability');
  }
  assert.equal(calls,0);
});

test('fork must keep the source environment and cannot be replayed after an ambiguous result', async () => {
  const { bridge, invoke } = fixture();
  let calls = 0;
  bridge.workspaces = { available: true, captureSessionEnvironment: async identity => ({ identity }), environmentCurrent: () => true };
  bridge.sessions = { async fork() { calls++; return {sessionId:'other'}; } };
  assert.equal((await invoke('session/fork', { sessionId:'source' })).error?.code,'operation/unknown');
  assert.equal(calls, 1);
});

test('a relative cwd cannot trigger an ungrouped creation before being rejected', async () => {
  const { bridge } = fixture();
  let calls = 0;
  bridge.workspaces = { available:true };
  bridge.sessions = { async create() { calls++; return {sessionId:'new'}; } };
  await assert.rejects(bridge.createLocalSession({cwd:'relative'}, false, () => {}), {code:'protocol/args-invalid'});
  assert.equal(calls,0);
});

test('deliverable scans pin the first cut even when later events arrive', async () => {
  const requests = [];
  const files = new FileService({ fs: {}, sessions: { async list() { return { items: [] }; },
    async page(args) {
      requests.push(args);
      return { cursor: 2, hasMore: requests.length === 1, records: [{ event: { seq: args.beforeSeq === undefined ? 2 : 0 } }] };
    } } });
  await files.list({ deviceId: 'd', bindingId: 'b' }, { sessionId: 'a' });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].throughSeq, 2);
});

test('a changed local environment cannot publish an in-flight read, or start a new send', async () => {
  const { bridge, invoke } = fixture();
  let current = true;
  const env = { path: '/same', identity: 'one' };
  bridge.workspaces = { available: true, captureSessionEnvironment: async () => env, environmentCurrent: () => current };
  bridge.files = { async read() { current = false; return { data: 'private' }; } };
  const response = await invoke('file/read', { sessionId: 'a', target: { seq: 1, index: 0 }, length: 1 });
  assert.equal(response.ok, false);
  assert.ok(!JSON.stringify(response).includes('private'));
  let sent = 0;
  bridge.sessions = { async prompt() { sent++; return { accepted: true }; } };
  const send = await invoke('session/send', { sessionId: 'a', requestId: 'request-one', content: [{ type: 'text', text: 'hello' }] });
  assert.equal(send.ok, false);
  assert.equal(sent, 0);
});

test('batch stop releases resources but only confirmed deletions retire grants, subscriptions and pending evidence', async () => {
  const { bridge, connection, listeners } = fixture();
  const released = [], deleted = [], pending = [], grants = [];
  bridge.store.current.manualOrders = { w: ['parent','child'], other: ['other'] };
  bridge.store.mutate = async change => change(bridge.store.current);
  bridge.transport = { readyConnections: () => [connection] };
  bridge.files = { retireSession: (id, sid) => released.push([id, sid]) };
  const stopped = [];
  bridge.sessions = { retireDeletedSession: id => deleted.push(id), stopSessionWork: id => stopped.push(id) };
  bridge.pending = { onSessionDeleted: id => pending.push(id) };
  bridge.platformPlane.sessions = { retireDeletedSessions: ids => grants.push(...ids) };
  bridge.registerWorkspaceLifecycle();
  await listeners.get('workspace/session-stop')({ sessionIds: ['parent', 'child'] });
  assert.deepEqual(released, [['test', 'parent'], ['test', 'child']]);
  assert.deepEqual(stopped, ['parent','child']);
  assert.deepEqual([deleted, pending, grants], [[], [], []]);
  assert.deepEqual(bridge.store.current.manualOrders.w, ['parent','child']);
  await listeners.get('workspace/session-deleted')({ sessionIds: ['child'] });
  assert.deepEqual([deleted, pending, grants], [['child'], ['child'], ['child']]);
  assert.deepEqual(bridge.store.current.manualOrders, { w: ['parent'], other: ['other'] });
});

test('a failed environment lookup cannot grow the stop tracking table', async () => {
  const { bridge, invoke } = fixture();
  bridge.workspaces = { available:true, captureSessionEnvironment: async () => { throw Error('unknown target'); } };
  for (let i=0;i<20;i++) assert.equal((await invoke('file/list', {sessionId: `missing-${i}`})).ok,false);
  assert.equal(bridge.sessionLifetimes.size, 0);
});

test('only negotiated search stays publishable if the host provider disappears after the controller returns', async () => {
  const { bridge, connection } = fixture();
  bridge.sessions = { searchAvailable:true, search:async()=>({items:[],hasMore:false}) };
  const frame={id:'request', method:'session/search', args:{query:'word'}};
  assert.equal((await bridge.handleRequest(connection,frame)).ok,true);
  bridge.sessions.searchAvailable=false;
  assert.throws(bridge.responseFences.get(frame), {code:'capability/unavailable'});
});

test('deleted session notifications cannot replay after an owner reconnects', () => {
  const notifications = new NotificationService({ hostBootId: 'boot', hostId: 'host', authorize: () => true });
  const user = { id: 'c', send() {} };
  const { cursor } = notifications.subscribe(user, {});
  for (const id of ['a', 'b']) notifications.onSessionEvent({ id, header: { id } }, { seq: 1, type: 'turn/end', time: 10, data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(notifications.subscribe(user, { cursor }).events.length, 2);
  notifications.retireDeletedSession('b');
  assert.deepEqual(notifications.subscribe(user, { cursor }).events.map(e => e.sessionId), ['a']);
});

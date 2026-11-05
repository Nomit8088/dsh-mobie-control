import assert from 'node:assert/strict';
import test from 'node:test';
import { PluginActionRegistry, registerPluginInteractionDemo } from '../src/plugin-interactions.ts';
import { apply as applyDemo } from '../src/plugin-interaction-demo.ts';
import { parsePluginInteractionFields, validatePluginInteractionValues, parsePluginInteractionListValue, parsePluginInteractionInvokeValue, parsePluginInteractionsInvokeArgs, PLUGIN_INTERACTION_LIMITS as L } from '../../mobile-protocol/src/plugin-interactions.ts';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const code = value => error => error.code === value;
function harness(t, options = {}) {
  let now = 1000, active = true, calls = 0;
  const disposers = [];
  const registry = new PluginActionRegistry(() => now, options.timeout ?? 100);
  t.after(() => registry.dispose());
  const caller = { effect(fn) { const dispose = fn(); disposers.push(dispose); return dispose; } };
  const owner = { deviceId: 'phone1', connection: {}, assertCurrent() { if (!active) { const error = new Error('revoked'); error.code = 'identity/revoked'; throw error; } } };
  const definition = { sessionId: 's1', pluginId: 'example.plugin', title: 'Example', actions: [{ id: 'go', label: 'Go' }], invoke(input, event) { calls++; return options.invoke?.(input, event) ?? [{ type: 'toast', text: 'Done' }]; } };
  const off = registry.service.register(caller, definition);
  const list = () => registry.list(owner, { sessionId: 's1' }).views[0];
  const args = (view = list(), requestId = 'req1') => ({ sessionId: 's1', viewId: view.viewId, token: view.token, actionId: view.actions[0].actionId, requestId });
  return { registry, owner, caller, definition, off, list, args, calls: () => calls, tick: n => { now += n; }, revoke: () => { active = false; }, unload: () => disposers.forEach(fn => fn()) };
}

test('registry issues opaque action/session/connection-bound cards and calls only the registered handler', async t => {
  let event, input;
  const h = harness(t, { invoke(i, e) { input = i; event = e; return [{ type: 'insert', text: 'draft' }]; } });
  const view = h.list();
  assert.notEqual(view.actions[0].actionId, 'go');
  assert.ok(view.viewId.length >= 32 && view.token.length >= 32);
  assert.deepEqual(await h.registry.invoke(h.owner, h.args(view)), { status: 'completed', effects: [{ type: 'insert', text: 'draft' }] });
  assert.equal(input.actionId, 'go');
  assert.equal(event.sessionId, 's1'); assert.equal(event.deviceId, 'phone1');
  assert.equal(h.calls(), 1);
});

test('list is empty for other sessions and forged token/action/session/connection cannot invoke or cancel', async t => {
  const h = harness(t), args = h.args();
  assert.deepEqual(h.registry.list(h.owner, { sessionId: 's2' }), { views: [] });
  for (const patch of [{ token: 'wrong' }, { sessionId: 's2' }, { viewId: 'wrong' }, { actionId: 'go' }]) await assert.rejects(h.registry.invoke(h.owner, { ...args, ...patch }));
  for (const owner of [{ ...h.owner, connection: {} }, { ...h.owner, deviceId: 'other' }]) {
    await assert.rejects(h.registry.invoke(owner, args), code('plugin/view-expired'));
    assert.throws(() => h.registry.cancel(owner, { sessionId: args.sessionId, viewId: args.viewId, token: args.token }), code('plugin/view-expired'));
  }
  assert.equal((await h.registry.invoke(h.owner, args)).status, 'completed'); assert.equal(h.calls(), 1);
});

test('identical concurrent request joins once, altered retry conflicts and another request consumes nothing', async t => {
  const d = deferred(), h = harness(t, { invoke: () => d.promise }), args = h.args();
  const a = h.registry.invoke(h.owner, args), b = h.registry.invoke(h.owner, args);
  await new Promise(setImmediate); assert.equal(h.calls(), 1);
  await assert.rejects(h.registry.invoke(h.owner, { ...args, requestId: 'another' }), code('plugin/view-consumed'));
  d.resolve([{ type: 'copy', text: 'copy' }]);
  assert.deepEqual(await a, await b);
  const retry = await h.registry.invoke(h.owner, args); retry.effects[0].text = 'tampered';
  assert.equal((await h.registry.invoke(h.owner, args)).effects[0].text, 'copy');
});

test('refresh retires consumed receipts and pending effects without replaying old authority', async t => {
  const d = deferred(), h = harness(t, { invoke: () => d.promise }), args = h.args();
  const pending = h.registry.invoke(h.owner, args); await new Promise(setImmediate);
  const rejection = assert.rejects(pending, code('plugin/view-expired'));
  const newView = h.list(); assert.notEqual(newView.viewId, args.viewId);
  await rejection; d.resolve([{ type: 'toast', text: 'late' }]);
  await assert.rejects(h.registry.invoke(h.owner, args), code('plugin/view-expired'));
  assert.equal(h.calls(), 1);
});

test('relist retires unused cards; expiry refuses handler dispatch', async t => {
  const h = harness(t), old = h.args(); h.list();
  await assert.rejects(h.registry.invoke(h.owner, old), code('plugin/view-expired'));
  const current = h.args(); h.tick(L.leaseMs);
  await assert.rejects(h.registry.invoke(h.owner, current), code('plugin/view-expired'));
  assert.equal(h.calls(), 0);
});

test('cancel aborts handler and suppresses its eventual result', async t => {
  const d = deferred(); let signal;
  const h = harness(t, { invoke(_i, event) { signal = event.signal; return d.promise; } }), args = h.args();
  const pending = h.registry.invoke(h.owner, args); await new Promise(setImmediate);
  const rejection = assert.rejects(pending, code('plugin/view-expired'));
  assert.deepEqual(h.registry.cancel(h.owner, { sessionId: 's1', viewId: args.viewId, token: args.token }), { cancelled: true });
  assert.equal(signal.aborted, true); await rejection;
  d.resolve([{ type: 'toast', text: 'late' }]);
  await assert.rejects(h.registry.invoke(h.owner, args)); assert.equal(h.calls(), 1);
});

for (const kind of ['connection', 'session', 'unload', 'dispose']) test(`${kind} revocation aborts in-flight work and rejects old lease`, async t => {
  const d = deferred(); let signal;
  const h = harness(t, { invoke(_i, e) { signal = e.signal; return d.promise; } }), args = h.args();
  const pending = h.registry.invoke(h.owner, args); await new Promise(setImmediate);
  const rejection = assert.rejects(pending);
  if (kind === 'connection') h.registry.revokeConnection(h.owner.connection);
  else if (kind === 'session') h.registry.revokeSession('s1');
  else if (kind === 'unload') h.unload(); else h.registry.dispose();
  assert.equal(signal.aborted, true); await rejection; d.resolve([]);
  await assert.rejects(h.registry.invoke(h.owner, args)); assert.equal(h.calls(), 1);
});

test('owner guard is checked before dispatch and after asynchronous completion', async t => {
  const d = deferred(), h = harness(t, { invoke: () => d.promise }), args = h.args();
  const pending = h.registry.invoke(h.owner, args); await new Promise(setImmediate); h.revoke(); d.resolve([{ type: 'toast', text: 'late' }]);
  await assert.rejects(pending, code('identity/revoked'));
  await assert.rejects(h.registry.invoke(h.owner, args), code('identity/revoked'));
  assert.throws(() => h.list(), code('identity/revoked'));
});

test('revoking ownership before plugin microtask suppresses synchronous handler prefix', async t => {
  const h = harness(t), args = h.args(), pending = h.registry.invoke(h.owner, args); h.revoke();
  await assert.rejects(pending, code('identity/revoked')); assert.equal(h.calls(), 0);
});

test('handler timeout returns unknown, aborts signal, caches uncertainty and never retries plugin', async t => {
  const d = deferred(); let signal;
  const h = harness(t, { timeout: 5, invoke(_i, e) { signal = e.signal; return d.promise; } }), args = h.args();
  assert.deepEqual(await h.registry.invoke(h.owner, args), { status: 'unknown', effects: [] });
  assert.equal(signal.aborted, true); d.resolve([{ type: 'insert', text: 'late' }]);
  assert.deepEqual(await h.registry.invoke(h.owner, args), { status: 'unknown', effects: [] }); assert.equal(h.calls(), 1);
});

test('late handler completion is unknown even when the event loop has not fired the deadline timer', async t => {
  const d = deferred(), h = harness(t, { invoke: () => d.promise }), args = h.args();
  const pending = h.registry.invoke(h.owner, args); await new Promise(setImmediate);
  h.tick(100); d.resolve([{ type: 'insert', text: 'late' }]);
  assert.deepEqual(await pending, { status: 'unknown', effects: [] });
});

test('repeated list without any consumed card does not exhaust retained receipt budget', t => {
  const h = harness(t); for (let i = 0; i < L.leases + 1; i++) assert.ok(h.list());
});

test('provider rejection is unknown and invalid effects reject without replay', async t => {
  const h = harness(t, { invoke() { throw new Error('private endpoint secret'); } }), args = h.args();
  assert.deepEqual(await h.registry.invoke(h.owner, args), { status: 'unknown', effects: [] });
  await h.registry.invoke(h.owner, args); assert.equal(h.calls(), 1);
  const bad = harness(t, { invoke: () => [{ type: 'command', command: 'send' }] }), badArgs = bad.args();
  await assert.rejects(bad.registry.invoke(bad.owner, badArgs), code('plugin/handler-failed'));
  await assert.rejects(bad.registry.invoke(bad.owner, badArgs), code('plugin/handler-failed')); assert.equal(bad.calls(), 1);
});

test('definition, listed view and invocation values are independent copies; unload is idempotent', async t => {
  const h = harness(t), view = h.list(), args = h.args(view);
  h.definition.actions[0].id = 'evil'; view.actions[0].actionId = 'evil';
  assert.equal((await h.registry.invoke(h.owner, args)).status, 'completed');
  h.off(); h.off(); h.unload(); assert.deepEqual(h.registry.list(h.owner, { sessionId: 's1' }), { views: [] });
});

test('button and typed form demo exercise a real explicit plugin registration; required confirm is enforced', async t => {
  const h = harness(t); h.off();
  applyDemo({ ...h.caller, mobileInteractions: h.registry.service }, { sessionId: 's1' });
  let view = h.list(), args = h.args(view);
  assert.equal(view.actions.length, 2);
  const values = { name: 'Cetus', tone: 'hello', tags: ['welcome'], confirm: false };
  await assert.rejects(h.registry.invoke(h.owner, { ...args, values }), code('plugin/invalid-params'));
  const result = await h.registry.invoke(h.owner, { ...args, values: { ...values, confirm: true } });
  assert.deepEqual(result.effects[0], { type: 'insert', text: '你好，Cetus！' });
  await assert.rejects(h.registry.invoke(h.owner, { ...args, values: { ...values, name: 'Other', confirm: true } }), code('plugin/request-conflict'));
  view = h.list(); args = h.args(view); args.actionId = view.actions[1].actionId;
  assert.equal((await h.registry.invoke(h.owner, args)).effects[0].type, 'toast');
});

test('per-connection work limit counts reservations before microtasks; completed receipts release concurrency', async t => {
  const d = deferred(), h = harness(t, { invoke: () => d.promise });
  for (let i = 0; i < 4; i++) h.registry.service.register(h.caller, { ...h.definition, pluginId: `plugin${i}` });
  const views = h.registry.list(h.owner, { sessionId: 's1' }).views;
  const pending = views.slice(0, 4).map(v => h.registry.invoke(h.owner, h.args(v)));
  await assert.rejects(h.registry.invoke(h.owner, h.args(views[4])), code('plugin/limit'));
  d.resolve([]); await Promise.all(pending);
  assert.equal((await h.registry.invoke(h.owner, h.args(views[4]))).status, 'completed');
});

const fields = () => parsePluginInteractionFields([
  { id: 'text', label: 'Text', type: 'text', required: true, maxLength: 10 },
  { id: 'select', label: 'Select', type: 'select', required: true, options: [{ value: 'one', label: 'One' }] },
  { id: 'multi', label: 'Multi', type: 'multiselect', options: [{ value: 'one', label: 'One' }, { value: 'two', label: 'Two' }] },
  { id: 'ok', label: 'Confirm', type: 'confirm', required: true },
]);
const values = () => ({ text: 'hello', select: 'one', multi: ['one'], ok: true });
test('shared form validator rejects unknown/wrong/missing/duplicate choices and false required confirmation', () => {
  assert.deepEqual({ ...validatePluginInteractionValues(fields(), values()) }, values());
  for (const invalid of [null, [], { ...values(), extra: 'x' }, { ...values(), text: ' '.repeat(2) }, { ...values(), text: 'x'.repeat(11) }, { ...values(), select: 'two' }, { ...values(), multi: ['one', 'one'] }, { ...values(), multi: ['three'] }, { ...values(), ok: false }, { ...values(), ok: 'true' }, { select: 'one', ok: true }]) assert.throws(() => validatePluginInteractionValues(fields(), invalid), code('plugin/invalid-params'));
});

test('protocol decoders reject action injection, unknown effects, duplicate ids, invalid budgets and malformed values', () => {
  const valid = { views: [{ viewId: 'v1', token: 't1', expiresAt: 10000, pluginId: 'p1', title: 'Title', actions: [{ actionId: 'a1', label: 'Action', fields: fields() }] }] };
  assert.equal(parsePluginInteractionListValue(valid).views.length, 1);
  for (const change of [v => v.views[0].actions[0].url = 'http://bad', v => v.views[0].actions.push(v.views[0].actions[0]), v => v.views[0].expiresAt = NaN, v => v.views[0].actions[0].fields[0].type = 'file', v => v.views = Array(17).fill(v.views[0]), v => v.views[0].text = 'x'.repeat(1001)]) {
    const bad = structuredClone(valid); change(bad); assert.throws(() => parsePluginInteractionListValue(bad), code('plugin/invalid-params'));
  }
  for (const effect of [{ type: 'command', text: 'run' }, { type: 'open', url: 'http://bad' }, { type: 'insert', text: 'ok', send: true }, { type: 'refresh', command: 'run' }, { type: 'toast', text: 'x'.repeat(161) }]) assert.throws(() => parsePluginInteractionInvokeValue({ status: 'completed', effects: [effect] }), code('plugin/invalid-params'));
  assert.throws(() => parsePluginInteractionInvokeValue({ status: 'unknown', effects: [{ type: 'toast', text: 'bad' }] }));
  const base = { sessionId: 's1', viewId: 'v', token: 't', actionId: 'a', requestId: 'r' };
  for (const value of [[], { value: 1 }, { value: {} }, { value: Array(17).fill('x') }, { value: 'x'.repeat(1001) }, JSON.parse('{"__proto__":"bad"}')]) assert.throws(() => parsePluginInteractionsInvokeArgs({ ...base, values: value }));
});

test('provider registration rejects duplicate ids, unsupported fields and inactive contexts', t => {
  const h = harness(t);
  for (const actions of [[{ id: 'same', label: 'A' }, { id: 'same', label: 'B' }], [{ id: 'bad id', label: 'A' }], [{ id: 'a', label: 'A', fields: [{ type: 'file', id: 'file', label: 'File' }] }], []]) assert.throws(() => h.registry.service.register(h.caller, { ...h.definition, actions }), code('plugin/invalid-params'));
  assert.throws(() => h.registry.service.register({ effect() {} }, h.definition), code('plugin/unavailable'));
});
